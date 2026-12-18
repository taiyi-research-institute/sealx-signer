// PIN throttle policy tests — verifies the persisted-limiter logic (pure module,
// no chrome dependency). Run: node --test test/pin-throttle.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    EMPTY_THROTTLE,
    MAX_PIN_ATTEMPTS,
    PIN_BASE_LOCK_MINUTES,
    normalizeThrottle,
    applyLockCheck,
    onPinSuccess,
    onPinFailure,
} from '../src/entries/background/utils/pin-throttle.js';

const MIN = 60 * 1000

test('normalizeThrottle tolerates missing/garbage storage', () => {
    assert.deepEqual(normalizeThrottle(undefined), EMPTY_THROTTLE);
    assert.deepEqual(normalizeThrottle({ failures: [1, 'x', 2], lockExpire: 'nope', lockCount: 3 }),
        { failures: [1, 2], lockExpire: 0, lockCount: 3 });
});

test('locks after MAX_PIN_ATTEMPTS failures in the window (10min)', () => {
    let s = { ...EMPTY_THROTTLE }
    const t0 = 1_000_000
    for (let i = 0; i < MAX_PIN_ATTEMPTS - 1; i++) s = onPinFailure(s, t0 + i);
    assert.equal(applyLockCheck(s, t0).locked, false, 'not locked before threshold');
    s = onPinFailure(s, t0 + 100)
    const chk = applyLockCheck(s, t0 + 100)
    assert.equal(chk.locked, true, 'locked at threshold');
    assert.equal(chk.remaining, PIN_BASE_LOCK_MINUTES, 'first lock = 10 minutes');
});

test('failures outside the window do not accumulate', () => {
    let s = { ...EMPTY_THROTTLE }
    const t0 = 5_000_000
    for (let i = 0; i < MAX_PIN_ATTEMPTS - 1; i++) s = onPinFailure(s, t0); // same instant
    // A failure well after the 1-minute window drops the old ones.
    s = onPinFailure(s, t0 + 2 * MIN)
    assert.equal(applyLockCheck(s, t0 + 2 * MIN).locked, false, 'old failures aged out');
});

test('exponential backoff escalates across successive locks', () => {
    let s = { ...EMPTY_THROTTLE }
    // Fail MAX times starting at `start`; lock is set at the last failure instant.
    const lock = (start) => {
        let now = start
        for (let i = 0; i < MAX_PIN_ATTEMPTS; i++) { now = start + i; s = onPinFailure(s, now) }
        return now
    }
    const t1 = lock(0)
    assert.equal(s.lockCount, 1, 'first lock')
    assert.equal(applyLockCheck(s, t1).remaining, 10, '1st lock = 10m')

    // Wait out the first lock, then fail again → escalating backoff.
    const t2 = lock(s.lockExpire + 1)
    assert.equal(s.lockCount, 2, 'second lock')
    assert.equal(applyLockCheck(s, t2).remaining, 20, '2nd lock = 20m')
});

test('applyLockCheck clears an expired lock but keeps backoff count', () => {
    const s = { failures: [], lockExpire: 1_000_000, lockCount: 3 }
    const { state, locked } = applyLockCheck(s, 2_000_000)
    assert.equal(locked, false);
    assert.equal(state.lockExpire, 0);
    assert.equal(state.lockCount, 3, 'lockCount preserved for escalation');
});

test('onPinSuccess resets everything including backoff', () => {
    assert.deepEqual(onPinSuccess(), EMPTY_THROTTLE);
});
