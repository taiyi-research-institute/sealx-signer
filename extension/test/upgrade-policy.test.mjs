import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    MAX_PROMPTS,
    UPGRADE_STATUS_PENDING,
    decideUpgrade,
    decideReexport,
    decideUpgradeSeed,
    securityStatus,
} from '../src/entries/background/utils/upgrade-policy.js';

test('decideUpgrade: only prompts when a legacy-pepper wallet exists and under cap', () => {
    assert.deepEqual(decideUpgrade({ walletExists: false, onLegacyPepper: true, prompts: 0 }), { action: 'none' });
    assert.deepEqual(decideUpgrade({ walletExists: true, onLegacyPepper: false, prompts: 0 }), { action: 'none' });
    assert.deepEqual(decideUpgrade({ walletExists: true, onLegacyPepper: true, prompts: 0 }), { action: 'prompt' });
});

test('decideUpgrade: soft-caps prompts (badge only afterwards, never blocks)', () => {
    assert.deepEqual(decideUpgrade({ walletExists: true, onLegacyPepper: true, prompts: MAX_PROMPTS - 1 }), { action: 'prompt' });
    // The agreed tail is a persistent badge, NOT silence: after the cap the user must still be able to
    // find the action. Returning 'none' here made the Key Management badge unreachable.
    assert.deepEqual(decideUpgrade({ walletExists: true, onLegacyPepper: true, prompts: MAX_PROMPTS }), { action: 'badge' });
    assert.deepEqual(decideUpgrade({ walletExists: true, onLegacyPepper: true, prompts: MAX_PROMPTS + 5 }), { action: 'badge' });
    // Capped means capped: never prompt again, however the counters are otherwise arranged.
    assert.equal(decideUpgrade({ walletExists: true, onLegacyPepper: true, prompts: MAX_PROMPTS }).action !== 'prompt', true);
});

test('decideUpgrade: tolerates missing prompts field', () => {
    assert.deepEqual(decideUpgrade({ walletExists: true, onLegacyPepper: true }), { action: 'prompt' });
    assert.deepEqual(decideUpgrade(undefined), { action: 'none' });
});

test('decideReexport: prompt up to the cap, then persistent badge', () => {
    assert.deepEqual(decideReexport({ upgradedSinceLastBackup: false, prompts: 0 }), { action: 'none' });
    assert.deepEqual(decideReexport({ upgradedSinceLastBackup: true, prompts: 2 }), { action: 'prompt' });
    assert.deepEqual(decideReexport({ upgradedSinceLastBackup: true, prompts: MAX_PROMPTS }), { action: 'badge' });
});

test('securityStatus folds both decisions and exposes both badge tails', () => {
    const needBoth = securityStatus({
        walletExists: true, onLegacyPepper: true, upgradePrompts: 0,
        upgradedSinceLastBackup: true, reexportPrompts: 0,
    });
    assert.deepEqual(needBoth, {
        needsUpgrade: true, upgradeBadge: false, needsReexport: true, reexportBadge: false,
        needsPinChange: false, pinBadge: false,
    });

    const badgeOnly = securityStatus({
        walletExists: true, onLegacyPepper: false, upgradePrompts: 9,
        upgradedSinceLastBackup: true, reexportPrompts: MAX_PROMPTS,
    });
    assert.deepEqual(badgeOnly, {
        needsUpgrade: false, upgradeBadge: false, needsReexport: false, reexportBadge: true,
        needsPinChange: false, pinBadge: false,
    });

    // Legacy wallet, prompts exhausted: no interrupt, but the badge must stay lit.
    const cappedUpgrade = securityStatus({
        walletExists: true, onLegacyPepper: true, upgradePrompts: MAX_PROMPTS,
        upgradedSinceLastBackup: false, reexportPrompts: 0,
    });
    assert.deepEqual(cappedUpgrade, {
        needsUpgrade: false, upgradeBadge: true, needsReexport: false, reexportBadge: false,
        needsPinChange: false, pinBadge: false,
    });

    const nothing = securityStatus({
        walletExists: false, onLegacyPepper: false, upgradedSinceLastBackup: false,
    });
    assert.deepEqual(nothing, {
        needsUpgrade: false, upgradeBadge: false, needsReexport: false, reexportBadge: false,
        needsPinChange: false, pinBadge: false,
    });
});

// ---- update-time detection (the marker must not re-nag or un-complete) ----

const seedBase = {
    hasPriorInfo: true, priorVersion: '1.2.3', currentVersion: '1.3.0',
    walletExists: true, onLegacyPepper: true, reason: 'update',
};

test('decideUpgradeSeed marks an updated install that still holds a legacy wallet', () => {
    assert.deepEqual(decideUpgradeSeed(seedBase), { seed: true, status: UPGRADE_STATUS_PENDING });
    // Version drift alone is enough even when chrome reports a non-'update' reason.
    assert.equal(decideUpgradeSeed({ ...seedBase, reason: 'chrome_update' }).seed, true);
});

test('decideUpgradeSeed leaves fresh installs alone (they are born on the install pepper)', () => {
    assert.deepEqual(decideUpgradeSeed({ ...seedBase, reason: 'install', hasPriorInfo: false }), { seed: false });
    assert.deepEqual(decideUpgradeSeed({ ...seedBase, hasPriorInfo: false }), { seed: false });
});

test('decideUpgradeSeed does nothing when there is no wallet or it is already protected', () => {
    assert.deepEqual(decideUpgradeSeed({ ...seedBase, walletExists: false }), { seed: false });
    assert.deepEqual(decideUpgradeSeed({ ...seedBase, onLegacyPepper: false }), { seed: false });
});

test('decideUpgradeSeed never re-seeds tracked state (no counter reset, no un-upgrading)', () => {
    assert.deepEqual(decideUpgradeSeed({ ...seedBase, existingStatus: 'pending' }), { seed: false });
    assert.deepEqual(decideUpgradeSeed({ ...seedBase, existingStatus: 'done' }), { seed: false });
});

test('decideUpgradeSeed needs an actual version change, not a same-version reinstall', () => {
    assert.deepEqual(decideUpgradeSeed({
        ...seedBase, reason: undefined, priorVersion: '1.3.0', currentVersion: '1.3.0',
    }), { seed: false });
    assert.deepEqual(decideUpgradeSeed(undefined), { seed: false });
});
