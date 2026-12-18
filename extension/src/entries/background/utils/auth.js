// Pure HMAC verification for panel-originated sensitive requests.
// Kept plain JS so it can be imported by TS code and tested with node --test.
const MAX_SKEW_MS = 60_000;

// One or more byte pairs of hex. Rejects empty, odd-length, and non-hex secrets
// so we never derive a degenerate/partial HMAC key.
const HEX_SECRET_RE = /^(?:[0-9a-fA-F]{2})+$/;
// computeSignature always emits lowercase hex (SHA-256 = 64 chars).
const SIG_RE = /^[0-9a-f]{64}$/;

const toHex = (bytes) => Array.from(new Uint8Array(bytes)).map(b => b.toString(16).padStart(2, '0')).join('');

/**
 * Deterministic JSON canonicalization: object keys are order-independent and it
 * matches JSON transport semantics for `undefined` (dropped from objects,
 * `null` as an array element). This matters because the panel signs the
 * pre-transport body while the background reconstructs it from the transported
 * (structured-clone/JSON) request — both sides must hash identical strings.
 *
 * `value` must be JSON-compatible: BigInt throws and Date serializes to `{}`.
 */
export const stableStringify = (value) => {
    if (value === undefined) return 'null'; // matches JSON array-element semantics
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map(k => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
};

export const buildAuthBody = ({ topic, payload, requestId, issuedAt }) => ({ topic, payload, requestId, issuedAt });

/**
 * Hex HMAC-SHA256 over the canonicalized body.
 *
 * Returns `null` for an invalid `secretHex` (not one-or-more byte pairs of hex)
 * so callers fail closed instead of throwing or deriving a degenerate key.
 * `body` must be JSON-compatible: BigInt throws and Date serializes to `{}`.
 *
 * WebCrypto is available in the MV3 service worker and in Node >= 20 globalThis.crypto.
 */
export const computeSignature = async (secretHex, body) => {
    if (typeof secretHex !== 'string' || !HEX_SECRET_RE.test(secretHex)) return null;
    const key = await crypto.subtle.importKey(
        'raw',
        new Uint8Array(secretHex.match(/.{1,2}/g).map(b => parseInt(b, 16))),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
    );
    const buf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(stableStringify(body)));
    return toHex(buf);
};

const timingSafeEqual = (a, b) => {
    if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
};

/**
 * @typedef {Object} AuthBody
 * @property {string} topic
 * @property {*}      payload   must be JSON-compatible
 * @property {string} requestId
 * @property {number} issuedAt  epoch ms
 */

/**
 * Verifies an HMAC auth envelope and enforces freshness + anti-replay.
 * Returns `null` when valid, else `'AUTH_INVALID'`.
 *
 * On success the passed `seen` Set is mutated (by reference) to record
 * `auth.requestId` — it is consumed. The caller MUST bound its size (e.g. prune
 * entries once they fall outside the skew window) or it will grow unbounded.
 *
 * @param {Object} p
 * @param {string}  p.secret   hex HMAC secret
 * @param {AuthBody} p.body    reconstructed from the transported request; must be
 *                             JSON-compatible (BigInt throws, Date serializes to `{}`)
 * @param {{sig?: string, issuedAt?: number, requestId?: string}} p.auth
 * @param {number}  p.now      current epoch ms
 * @param {Set<string>} p.seen already-consumed requestIds (mutated on success)
 * @returns {null | 'AUTH_INVALID'}
 */
export const verifyAuthSignature = async ({ secret, body, auth, now, seen }) => {
    if (!auth?.sig || typeof auth.sig !== 'string' || !SIG_RE.test(auth.sig)) return 'AUTH_INVALID';
    if (!Number.isFinite(now) || !Number.isFinite(auth.issuedAt) || Math.abs(now - auth.issuedAt) > MAX_SKEW_MS) return 'AUTH_INVALID';
    if (!auth.requestId || seen.has(auth.requestId)) return 'AUTH_INVALID';
    const expected = await computeSignature(secret, body);
    if (expected === null || !timingSafeEqual(expected, auth.sig)) return 'AUTH_INVALID';
    seen.add(auth.requestId);
    return null;
};
