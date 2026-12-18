// Pure per-bundle throttle policy for the RECOVERY PASSWORD (tpPin) — separate from the login-PIN
// bucket in pin-throttle.js. No chrome/DOM dependency so it is unit-testable.
//
// Why a second bucket: VERIFY_TEMP_CODE authenticates a backup bundle with the recovery password
// and, before this, had zero attempt limiting while every failed try costs ~1.9M PBKDF2 rounds
// (helper.ts:56/73 + crypto.ts:24 + the md5-era fallback) — an unlimited oracle that also froze
// the UI. The login PIN throttle lives in getPrivateKey/getAddressByPin and never sees this path.
//
// Envelope-level protection (GCM / PBKDF2) is offline anyway; this only stops the SW from being
// an online oracle and from being CPU-DoSed through repeated wrong guesses.

export const MAX_BUNDLE_ATTEMPTS = 8
export const BUNDLE_WINDOW_MS = 60 * 1000
export const BUNDLE_BASE_LOCK_MINUTES = 5
/** Upper bound on tracked bundles so the persisted map cannot grow without limit. */
export const MAX_TRACKED_BUNDLES = 64

/**
 * @typedef {Object} BundleThrottleState
 * @property {number[]} failures
 * @property {number}   lockExpire
 * @property {number}   lockCount
 */
/** @type {BundleThrottleState} */
export const EMPTY_BUNDLE_THROTTLE = { failures: [], lockExpire: 0, lockCount: 0 }

/**
 * @param {Partial<BundleThrottleState>|null|undefined} v
 * @returns {BundleThrottleState}
 */
export function normalizeBundleThrottle(v) {
    if (!v || typeof v !== 'object') return { ...EMPTY_BUNDLE_THROTTLE }
    return {
        failures: Array.isArray(v.failures) ? v.failures.filter((t) => typeof t === 'number') : [],
        lockExpire: typeof v.lockExpire === 'number' ? v.lockExpire : 0,
        lockCount: typeof v.lockCount === 'number' ? v.lockCount : 0,
    }
}

/** @param {BundleThrottleState} s @param {number} now */
export function remainingBundleLockMinutes(s, now) {
    return s.lockExpire > 0 && now < s.lockExpire ? Math.ceil((s.lockExpire - now) / 60000) : 0
}

/** @param {BundleThrottleState} s @param {number} now */
export function applyBundleLockCheck(s, now) {
    const remaining = remainingBundleLockMinutes(s, now)
    if (remaining > 0) return { state: s, locked: true, remaining }
    if (s.lockExpire > 0) return { state: { failures: [], lockExpire: 0, lockCount: s.lockCount }, locked: false, remaining: 0 }
    return { state: s, locked: false, remaining: 0 }
}

/** @returns {BundleThrottleState} */
export function onBundleSuccess() {
    return { failures: [], lockExpire: 0, lockCount: 0 }
}

/** @param {BundleThrottleState} s @param {number} now @returns {BundleThrottleState} */
export function onBundleFailure(s, now) {
    const cutoff = now - BUNDLE_WINDOW_MS
    const failures = [...s.failures.filter((t) => t > cutoff), now]
    if (failures.length >= MAX_BUNDLE_ATTEMPTS) {
        const lockCount = s.lockCount + 1
        const lockMs = BUNDLE_BASE_LOCK_MINUTES * 60 * 1000 * Math.pow(2, lockCount - 1)
        return { failures: [], lockExpire: now + lockMs, lockCount }
    }
    return { failures, lockExpire: s.lockExpire, lockCount: s.lockCount }
}

/**
 * Bound the persisted bucket map, keeping the most recently touched entries.
 * @param {Record<string, {at: number}>} map
 * @param {number} [max]
 */
export function pruneBucketMap(map, max = MAX_TRACKED_BUNDLES) {
    const entries = Object.entries(map || {})
    if (entries.length <= max) return map || {}
    entries.sort((a, b) => (b[1]?.at ?? 0) - (a[1]?.at ?? 0))
    /** @type {Record<string, {at: number}>} */
    const out = {}
    for (const [k, v] of entries.slice(0, max)) out[k] = v
    return out
}
