// Pure HMAC verification for panel-originated sensitive requests.
// Kept plain JS so it can be imported by TS code and tested with node --test.
const MAX_SKEW_MS = 60_000;

const toHex = (bytes) => Array.from(new Uint8Array(bytes)).map(b => b.toString(16).padStart(2, '0')).join('');

export const stableStringify = (value) => {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
    const keys = Object.keys(value).sort();
    return `{${keys.map(k => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
};

export const buildAuthBody = ({ topic, payload, requestId, issuedAt }) => ({ topic, payload, requestId, issuedAt });

// WebCrypto is available in the MV3 service worker and in Node >= 20 globalThis.crypto.
export const computeSignature = async (secretHex, body) => {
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
 * Returns null when valid, else an error code.
 * @param {{secret: string, body: object, auth: {sig?: string, issuedAt?: number, requestId?: string}, now: number, seen: Set<string>}} p
 */
export const verifyAuthSignature = async ({ secret, body, auth, now, seen }) => {
    if (!auth?.sig || typeof auth.sig !== 'string') return 'AUTH_INVALID';
    if (!Number.isFinite(auth.issuedAt) || Math.abs(now - auth.issuedAt) > MAX_SKEW_MS) return 'AUTH_INVALID';
    if (!auth.requestId || seen.has(auth.requestId)) return 'AUTH_INVALID';
    const expected = await computeSignature(secret, body);
    return timingSafeEqual(expected, auth.sig) ? null : 'AUTH_INVALID';
};
