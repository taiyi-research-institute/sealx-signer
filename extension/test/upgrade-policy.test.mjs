import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    MAX_PROMPTS,
    decideUpgrade,
    decideReexport,
    securityStatus,
} from '../src/entries/background/utils/upgrade-policy.js';

test('decideUpgrade: only prompts when a legacy-pepper wallet exists and under cap', () => {
    assert.deepEqual(decideUpgrade({ walletExists: false, onLegacyPepper: true, prompts: 0 }), { action: 'none' });
    assert.deepEqual(decideUpgrade({ walletExists: true, onLegacyPepper: false, prompts: 0 }), { action: 'none' });
    assert.deepEqual(decideUpgrade({ walletExists: true, onLegacyPepper: true, prompts: 0 }), { action: 'prompt' });
});

test('decideUpgrade: soft-caps prompts (badge only afterwards, never blocks)', () => {
    assert.deepEqual(decideUpgrade({ walletExists: true, onLegacyPepper: true, prompts: MAX_PROMPTS - 1 }), { action: 'prompt' });
    assert.deepEqual(decideUpgrade({ walletExists: true, onLegacyPepper: true, prompts: MAX_PROMPTS }), { action: 'none' });
    assert.deepEqual(decideUpgrade({ walletExists: true, onLegacyPepper: true, prompts: MAX_PROMPTS + 5 }), { action: 'none' });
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

test('securityStatus folds both decisions', () => {
    const needBoth = securityStatus({
        walletExists: true, onLegacyPepper: true, upgradePrompts: 0,
        upgradedSinceLastBackup: true, reexportPrompts: 0,
    });
    assert.deepEqual(needBoth, { needsUpgrade: true, needsReexport: true, reexportBadge: false });

    const badgeOnly = securityStatus({
        walletExists: true, onLegacyPepper: false, upgradePrompts: 9,
        upgradedSinceLastBackup: true, reexportPrompts: MAX_PROMPTS,
    });
    assert.deepEqual(badgeOnly, { needsUpgrade: false, needsReexport: false, reexportBadge: true });

    const nothing = securityStatus({
        walletExists: false, onLegacyPepper: false, upgradedSinceLastBackup: false,
    });
    assert.deepEqual(nothing, { needsUpgrade: false, needsReexport: false, reexportBadge: false });
});
