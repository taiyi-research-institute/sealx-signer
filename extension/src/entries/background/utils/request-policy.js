// Payload policy for values that reach the background from another context.
//
// Two distinct problems this module solves:
//  1. `header.host` is page-controlled (MessagerBase builds it from window.location.host), so
//     it cannot be trusted to identify who a request is from. The only trustworthy site
//     identity is the transport origin the background stamped on receipt (`senderOrigin`).
//  2. Numeric/string payloads were stored unvalidated; `set-screen-off-timer` accepted any
//     number and wrote it to durable storage, where it feeds session expiry
//     (`expire = Date.now() + sessionTimeout * 60_000`). A page could set 1e12 and disable the
//     wallet's auto-lock permanently — silently, surviving restarts.

/** Panel UI offers 1–30 (set-session-expire TIMER_OPTIONS); the ceiling here is a hard bound,
 *  not a UI mirror: it keeps auto-lock meaningful while leaving room for policy changes. */
export const MIN_SESSION_TIMEOUT_MINUTES = 1;
export const MAX_SESSION_TIMEOUT_MINUTES = 1440;

/** Ceiling for identity strings written into storage keys (userId), to bound record churn. */
export const MAX_USER_ID_LENGTH = 256;

/** Ceiling for the page-supplied site title that is persisted and shown in the panel. */
export const MAX_TITLE_LENGTH = 200;

/**
 * Read-side normalization for a sessionTimeout ALREADY in storage.
 *
 * Validation on the write path is not enough for an upgrade: records poisoned before the fix
 * (e.g. a page having stored 1e12) survive it, and `expire = Date.now() + sessionTimeout * 60_000`
 * is computed from the stored value, so auto-lock would stay disabled forever on existing
 * installs. Every read of that field clamps through here instead.
 *
 * `fallback` is the caller's historical default (generateSession used 3, the settings read used 5)
 * so healing a bogus value does not silently change the lock timeout for users who never set one.
 * @param {unknown} value
 * @param {number} fallback
 * @returns {number} a minute count within MIN..MAX
 */
export const clampSessionTimeout = (value, fallback = 5) => {
    const result = normalizeSessionTimeout(value);
    if (result.ok) return result.minutes;
    // Anything out of range is healed to the caller's default rather than clamped to the ceiling:
    // the panel UI only ever writes 1..30, so a stored 1e12 can only have come from the old
    // unvalidated page-reachable path. Clamping it to 1440 would preserve the attacker's intent.
    return normalizeSessionTimeout(fallback).ok ? fallback : MIN_SESSION_TIMEOUT_MINUTES;
};

/**
 * Validate the screen-off timer payload.
 * @param {unknown} value
 * @returns {{ok: true, minutes: number} | {ok: false, reason: string}}
 */
export const normalizeSessionTimeout = (value) => {
    // Reject strings/booleans deliberately: the panel sends a number, and coercion is what
    // let '1e400' style input through a naive `Number(value)` check.
    if (typeof value !== 'number') return { ok: false, reason: 'timeout must be a number' };
    if (!Number.isFinite(value)) return { ok: false, reason: 'timeout must be finite' };
    if (!Number.isInteger(value)) return { ok: false, reason: 'timeout must be a whole minute count' };
    if (value < MIN_SESSION_TIMEOUT_MINUTES) return { ok: false, reason: 'timeout below minimum' };
    if (value > MAX_SESSION_TIMEOUT_MINUTES) return { ok: false, reason: 'timeout above maximum' };
    return { ok: true, minutes: value };
};

/**
 * The web host a request actually came from, derived from the stamped transport origin.
 * Returns '' when the transport carries no usable web host (extension page, opaque/sandboxed
 * origin, missing stamp) — callers must treat '' as "cannot identify the site", not as a host.
 * Uses `URL.host` (not `hostname`) to match what pages put in `header.host`, which comes from
 * `window.location.host` and therefore includes a non-default port.
 * @param {unknown} senderOrigin
 * @returns {string}
 */
export const hostFromTransport = (senderOrigin) => {
    if (typeof senderOrigin !== 'string' || senderOrigin === '') return '';
    // Sandboxed frames serialize an opaque origin as the literal string "null".
    if (senderOrigin === 'null') return '';
    try {
        const url = new URL(senderOrigin);
        if (url.protocol === 'http:' || url.protocol === 'https:') return url.host;
    } catch {
        // Not a parseable URL: fail closed.
    }
    return '';
};

/**
 * Normalize a page-supplied userId before it becomes part of a storage key.
 * @param {unknown} value
 * @returns {{ok: true, userId: string} | {ok: false, reason: string}}
 */
export const normalizeUserId = (value) => {
    // The SDK passes either a string or a numeric id from the site's auth system.
    if (typeof value !== 'string' && typeof value !== 'number') return { ok: false, reason: 'userId must be a string or number' };
    const userId = String(value).trim();
    if (userId === '') return { ok: false, reason: 'userId is empty' };
    if (userId.length > MAX_USER_ID_LENGTH) return { ok: false, reason: 'userId too long' };
    // Control characters would corrupt records/logs; reject rather than strip.
    const hasControlChar = Array.from(userId).some((ch) => {
        const code = ch.codePointAt(0);
        return code < 0x20 || code === 0x7f;
    });
    if (hasControlChar) return { ok: false, reason: 'userId contains control characters' };
    return { ok: true, userId };
};

/**
 * Bound a page-supplied site title. It is attacker-controlled text that gets persisted and
 * rendered in the panel, so cap its length and drop control characters instead of trusting the
 * caller. Character-wise filtering (not a regex) keeps this file free of raw control bytes.
 * @param {unknown} value
 * @returns {string}
 */
export const normalizeSiteTitle = (value) => {
    if (typeof value !== 'string') return '';
    let out = '';
    for (const ch of value) {
        const code = ch.codePointAt(0);
        if (code < 0x20 || code === 0x7f) continue;
        out += ch;
        if (out.length >= MAX_TITLE_LENGTH) break;
    }
    return out;
};
