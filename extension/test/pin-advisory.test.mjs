import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    MAX_PROMPTS,
    decidePinAdvisory,
    securityStatus,
} from '../src/entries/background/utils/upgrade-policy.js';

// The post-login weak-PIN advisory (P3c). The SW never sees a raw PIN, so the panel rates it during
// a successful unlock and reports the verdict; these cover what the SW does with that verdict, and
// that the wiring around it stays panel-only and counter-preserving.

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const BG = read('../src/entries/background/index.ts');
const STATE = read('../src/entries/background/state/index.ts');
const LOGIN = read('../src/entries/popup/components/login/index.tsx');
const RESET = read('../src/entries/popup/components/reset-pin/index.tsx');

const HOURS = 60 * 60 * 1000;
const DAYS = 24 * HOURS;
const base = { level: 'weak', reportedAt: 1000, prompts: 0, now: 1000, freshnessMs: 30 * DAYS };

// ---- the decision ----

test('a fresh weak/fair verdict prompts, then falls back to a badge after the cap', () => {
    assert.deepEqual(decidePinAdvisory({ ...base, level: 'weak' }), { action: 'prompt' });
    assert.deepEqual(decidePinAdvisory({ ...base, level: 'fair' }), { action: 'prompt' });
    assert.deepEqual(
        decidePinAdvisory({ ...base, prompts: MAX_PROMPTS }),
        { action: 'badge' },
        'the interrupt stops but the Key Management entry point stays',
    );
});

test('nothing is offered without a usable verdict', () => {
    for (const level of ['strong', undefined, '', 'STRONG', 'nonsense']) {
        assert.deepEqual(decidePinAdvisory({ ...base, level }), { action: 'none' }, `level ${level}`);
    }
    assert.deepEqual(decidePinAdvisory(undefined), { action: 'none' });
    assert.deepEqual(decidePinAdvisory({ level: 'weak' }), { action: 'none' }, 'no timestamp');
    assert.deepEqual(decidePinAdvisory({ ...base, reportedAt: 0 }), { action: 'none' });
    assert.deepEqual(decidePinAdvisory({ ...base, reportedAt: 'now' }), { action: 'none' });
});

test('a stale verdict goes quiet instead of nagging forever', () => {
    // The reset screen reports a fresh verdict, and a strong one is never written at all — so the
    // only way a stale 'weak' can survive is a user who never logged in again, and that must expire.
    const stale = { ...base, reportedAt: 1000, now: 1000 + 180 * DAYS, freshnessMs: 30 * DAYS };
    assert.deepEqual(decidePinAdvisory(stale), { action: 'none' });
    const fresh = { ...base, reportedAt: 1000, now: 1000 + 3 * DAYS, freshnessMs: 30 * DAYS };
    assert.deepEqual(decidePinAdvisory(fresh), { action: 'prompt' });
});

test('securityStatus exposes the PIN advisory alongside the other two', () => {
    const weak = securityStatus({
        walletExists: true, onLegacyPepper: false, upgradePrompts: 0,
        upgradedSinceLastBackup: false, reexportPrompts: 0,
        level: 'weak', reportedAt: 500, pinPrompts: 0, now: 500, freshnessMs: 30 * DAYS,
    });
    assert.equal(weak.needsPinChange, true);
    assert.equal(weak.pinBadge, false);
    assert.equal(weak.needsUpgrade, false);

    const capped = securityStatus({
        walletExists: true, onLegacyPepper: false, upgradePrompts: 0,
        upgradedSinceLastBackup: false, reexportPrompts: 0,
        level: 'fair', reportedAt: 500, pinPrompts: MAX_PROMPTS, now: 500, freshnessMs: 30 * DAYS,
    });
    assert.equal(capped.needsPinChange, false);
    assert.equal(capped.pinBadge, true);

    // With no verdict at all the two keys must still be present and false (the panel reads them).
    const none = securityStatus({ walletExists: true, onLegacyPepper: false, upgradedSinceLastBackup: false });
    assert.deepEqual(none, {
        needsUpgrade: false, upgradeBadge: false, needsReexport: false, reexportBadge: false,
        needsPinChange: false, pinBadge: false,
    });
});

// ---- the wiring ----

test('the assessment RPC is panel-only and carries no PIN value', () => {
    const start = BG.indexOf('messager.on(SealxTopic.RECORD_PIN_POLICY');
    assert.ok(start > -1, 'the handler exists');
    const body = BG.slice(start, BG.indexOf('\nmessager.on', start + 1));
    assert.match(body, /if \(!isPanelOrigin\(request\)\)/, 'a page must not reach it');
    assert.match(body, /isPanelOrigin|isTopicAllowed/);
    // Only the verdict travels: level + reason codes, never the PIN or its material.
    assert.doesNotMatch(body, /\b(value|userPin|rawPin|legacyPin)\b/, 'the PIN value is never sent');
    assert.doesNotMatch(body, /hashPin|material/i, 'the SW is told about the PIN, not given it');
    // 'strong' must be ACCEPTED and recorded: it OVERWRITES a prior weak/fair verdict, which is how
    // a PIN the user strengthened stops naging. It must NOT early-return (a no-op left a stale weak
    // advisory showing for up to the freshness window).
    assert.doesNotMatch(body, /level === 'strong'\) return true/, 'strong must not be skipped');
    assert.match(body, /recordPinPolicyAssessment\(/);
    assert.match(body, /Invalid PIN level/);
});

test('the panel reports the verdict only after a real success', () => {
    for (const [name, src] of [['login', LOGIN], ['reset-pin', RESET]]) {
        assert.match(src, /const assessment = evaluatePin\(value\)/, `${name} must rate the PIN`);
        // Every level is reported, 'strong' included: a strong verdict is how a stored weak clears.
        assert.doesNotMatch(src, /assessment\.level !== 'strong'/, `${name} must not skip a strong PIN`);
        assert.match(
            src,
            /reportPinPolicy\(\{ level: assessment\.level, reasons: assessment\.reasons/,
            `${name} must send the verdict only`,
        );
        assert.doesNotMatch(src, /reportPinPolicy\(\{[^}]*\bvalue\b/, `${name} must not send the PIN`);
        assert.doesNotMatch(src, /reportPinPolicy\(\{[^}]*hashPin/, `${name} must not send material`);
        // Best-effort: an advisory may never fail the operation it rides on.
        assert.match(src, /reportPinPolicy\([^)]*\)\.catch\(\(\) => \{\}\)/);
    }
    // In login the report sits inside the success branch, after the login call resolved.
    const res = LOGIN.indexOf('const res = await login(');
    assert.ok(res > -1 && LOGIN.indexOf('reportPinPolicy(') > res, 'login reports after its unlock');
});

test('assessment writes preserve an earned counter, and "use it anyway" parks it at the cap', () => {
    const start = STATE.indexOf('export const recordPinPolicyAssessment');
    const body = STATE.slice(start, STATE.indexOf('export const recordPinPrompt'));
    assert.match(body, /pinPrompts: opts\?\.acknowledged \? MAX_PROMPTS : \(info\.pinPolicy\?\.pinPrompts \?\? 0\)/,
        'an acknowledged weak PIN must not be re-nagged; an unacknowledged one keeps its count');
    assert.ok(MAX_PROMPTS > 0, 'the park value must actually be the cap');

    const promptBody = STATE.slice(
        STATE.indexOf('export const recordPinPrompt'),
        STATE.indexOf('export const initializeSealxInfo'),
    );
    assert.match(promptBody, /pinPrompts: info\.pinPolicy\.pinPrompts \+ 1/);
    assert.match(promptBody, /if \(!info\?\.pinPolicy\) return/, 'nothing to count when there is no verdict');
    // Serialized like the other prompt counters so concurrent writes cannot lose an increment.
    assert.match(promptBody, /await withDbLock\(/);
});

test('Home and Key Management offer the PIN change in place, through the SAME banner', () => {
    const HOME = read('../src/entries/popup/components/home/index.tsx');
    const KEYMANAGE = read('../src/entries/popup/components/key-manage/index.tsx');
    const BANNER = read('../src/components/security-banner/index.tsx');
    // Home no longer redirects: it renders the advisory in place and only navigates when clicked.
    assert.match(HOME, /if \(status\.needsPinChange\)[\s\S]{0,300}to: '\/reset-pin'/);
    // Counted when the banner is SHOWN (not only on click), so ignoring it still advances the cap.
    assert.match(HOME, /recordSecurityPrompt\(adv\.kind\)/);
    assert.match(HOME, /<SecurityBanner/);
    // Ordered last: the other two are about the key's protection, this one about the user's choice.
    assert.ok(
        HOME.indexOf('status.needsPinChange') > HOME.indexOf('status.needsReexport'),
        'the PIN advisory must not pre-empt the protection prompts',
    );
    assert.match(KEYMANAGE, /status\.needsPinChange \|\| status\.pinBadge/);
    assert.match(KEYMANAGE, /navigate\('\/reset-pin', \{ state: \{ reason: 'weak-pin' \} \}\)/);
    // One component for every advisory, which is what makes "they look the same" a fact rather than
    // a hope — the PIN banner used to be a hand-copied div with different styling.
    for (const [name, src] of [['home', HOME], ['key-manage', KEYMANAGE]]) {
        assert.match(src, /import SecurityBanner from ['"]@src\/components\/security-banner['"]/, name);
        assert.doesNotMatch(src, /key-upgrade-banner/, name + ' must not hand-roll its own banner');
    }
    assert.match(BANNER, /security-banner/);
    assert.match(BANNER, /security-banner-action/);
});
