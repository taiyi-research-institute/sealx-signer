// Pure PIN-throttle policy — no chrome/DOM dependency so it's unit-testable.
// Plain JS (with JSDoc types) so it loads in both the Vite bundle and node:test.
//
// Persisted by the background service worker to chrome.storage.local so the
// limiter survives SW restarts (otherwise terminating the SW reset the counter,
// letting an attacker bypass the lock by forcing restarts).

export const MAX_PIN_ATTEMPTS = 10
export const PIN_WINDOW_MS = 60 * 1000 // 1 minute sliding window
export const PIN_BASE_LOCK_MINUTES = 10

/**
 * @typedef {Object} PinThrottleState
 * @property {number[]} failures   timestamps of failures in current window
 * @property {number}   lockExpire epoch ms until which PINs are locked (0 = not locked)
 * @property {number}   lockCount  number of times locked (for exponential backoff)
 */

/** @type {PinThrottleState} */
export const EMPTY_THROTTLE = { failures: [], lockExpire: 0, lockCount: 0 }

/**
 * Normalizes whatever was read from storage into a valid state.
 * @param {Partial<PinThrottleState>|null|undefined} v
 * @returns {PinThrottleState}
 */
export function normalizeThrottle(v) {
    if (!v || typeof v !== 'object') return { ...EMPTY_THROTTLE }
    return {
        failures: Array.isArray(v.failures) ? v.failures.filter((t) => typeof t === 'number') : [],
        lockExpire: typeof v.lockExpire === 'number' ? v.lockExpire : 0,
        lockCount: typeof v.lockCount === 'number' ? v.lockCount : 0,
    }
}

/**
 * Remaining whole minutes if currently locked, else 0.
 * @param {PinThrottleState} s
 * @param {number} now
 */
export function remainingLockMinutes(s, now) {
    return s.lockExpire > 0 && now < s.lockExpire ? Math.ceil((s.lockExpire - now) / 60000) : 0
}

/**
 * Applies a lock-expiry check. Returns the (possibly cleared) state and whether
 * the caller is locked. lockCount is preserved so backoff keeps escalating.
 * @param {PinThrottleState} s
 * @param {number} now
 * @returns {{ state: PinThrottleState, locked: boolean, remaining: number }}
 */
export function applyLockCheck(s, now) {
    const remaining = remainingLockMinutes(s, now)
    if (remaining > 0) return { state: s, locked: true, remaining }
    if (s.lockExpire > 0) return { state: { failures: [], lockExpire: 0, lockCount: s.lockCount }, locked: false, remaining: 0 }
    return { state: s, locked: false, remaining: 0 }
}

/** A correct PIN: reset everything, including the backoff counter. @returns {PinThrottleState} */
export function onPinSuccess() {
    return { failures: [], lockExpire: 0, lockCount: 0 }
}

/**
 * A wrong PIN: add to the window; lock with exponential backoff at the threshold.
 * @param {PinThrottleState} s
 * @param {number} now
 * @returns {PinThrottleState}
 */
export function onPinFailure(s, now) {
    const cutoff = now - PIN_WINDOW_MS
    const failures = [...s.failures.filter((t) => t > cutoff), now]
    if (failures.length >= MAX_PIN_ATTEMPTS) {
        const lockCount = s.lockCount + 1
        // Exponential backoff: 10min, 20min, 40min, 80min, ...
        const lockMs = PIN_BASE_LOCK_MINUTES * 60 * 1000 * Math.pow(2, lockCount - 1)
        return { failures: [], lockExpire: now + lockMs, lockCount }
    }
    return { failures, lockExpire: s.lockExpire, lockCount: s.lockCount }
}
