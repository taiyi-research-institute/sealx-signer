// Recovery-password (tpPin) throttle policy tests — pure module, no chrome dependency.
// Separate bucket from the login-PIN throttle: VERIFY_TEMP_CODE used to have no attempt limit
// while every miss costs ~1.9M PBKDF2 rounds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    EMPTY_BUNDLE_THROTTLE,
    MAX_BUNDLE_ATTEMPTS,
    BUNDLE_BASE_LOCK_MINUTES,
    normalizeBundleThrottle,
    applyBundleLockCheck,
    onBundleSuccess,
    onBundleFailure,
    pruneBucketMap,
    MAX_TRACKED_BUNDLES,
} from '../src/entries/background/utils/bundle-throttle.js';

const MIN = 60 * 1000;

test('normalizeBundleThrottle tolerates missing/garbage storage', () => {
    assert.deepEqual(normalizeBundleThrottle(undefined), EMPTY_BUNDLE_THROTTLE);
    assert.deepEqual(
        normalizeBundleThrottle({ failures: [1, 'x', 2], lockExpire: 'nope', lockCount: 3 }),
        { failures: [1, 2], lockExpire: 0, lockCount: 3 },
    );
});

test('locks after MAX_BUNDLE_ATTEMPTS failures in the window', () => {
    let s = { ...EMPTY_BUNDLE_THROTTLE };
    const t0 = 1_000_000;
    for (let i = 0; i < MAX_BUNDLE_ATTEMPTS - 1; i++) s = onBundleFailure(s, t0 + i);
    assert.equal(applyBundleLockCheck(s, t0).locked, false, 'not locked before threshold');
    s = onBundleFailure(s, t0 + 100);
    const chk = applyBundleLockCheck(s, t0 + 100);
    assert.equal(chk.locked, true, 'locked at threshold');
    assert.equal(chk.remaining, BUNDLE_BASE_LOCK_MINUTES, 'first lock = base minutes');
});

test('failures outside the window do not accumulate', () => {
    let s = { ...EMPTY_BUNDLE_THROTTLE };
    const t0 = 5_000_000;
    for (let i = 0; i < MAX_BUNDLE_ATTEMPTS - 1; i++) s = onBundleFailure(s, t0);
    s = onBundleFailure(s, t0 + 2 * MIN);
    assert.equal(applyBundleLockCheck(s, t0 + 2 * MIN).locked, false, 'old failures aged out');
});

test('exponential backoff escalates across successive locks', () => {
    let s = { ...EMPTY_BUNDLE_THROTTLE };
    const lock = (start) => {
        let now = start;
        for (let i = 0; i < MAX_BUNDLE_ATTEMPTS; i++) { now = start + i; s = onBundleFailure(s, now); }
        return now;
    };
    const t1 = lock(0);
    assert.equal(applyBundleLockCheck(s, t1).remaining, BUNDLE_BASE_LOCK_MINUTES, '1st lock');
    const t2 = lock(s.lockExpire + 1);
    assert.equal(s.lockCount, 2, 'second lock');
    assert.equal(applyBundleLockCheck(s, t2).remaining, BUNDLE_BASE_LOCK_MINUTES * 2, '2nd lock doubles');
});

test('applyBundleLockCheck clears an expired lock but keeps backoff count', () => {
    const s = { failures: [], lockExpire: 1_000_000, lockCount: 3 };
    const { state, locked } = applyBundleLockCheck(s, 2_000_000);
    assert.equal(locked, false);
    assert.equal(state.lockExpire, 0);
    assert.equal(state.lockCount, 3, 'lockCount preserved for escalation');
});

test('onBundleSuccess resets everything including backoff', () => {
    assert.deepEqual(onBundleSuccess(), EMPTY_BUNDLE_THROTTLE);
});

test('pruneBucketMap bounds the persisted map, keeping most recent', () => {
    const map = {};
    for (let i = 0; i < MAX_TRACKED_BUNDLES + 5; i++) map[`b${i}`] = { at: i };
    const pruned = pruneBucketMap(map);
    assert.equal(Object.keys(pruned).length, MAX_TRACKED_BUNDLES);
    assert.ok(pruned[`b${MAX_TRACKED_BUNDLES + 4}`], 'kept the most recent');
    assert.equal(pruned.b0, undefined, 'dropped the oldest');
});
