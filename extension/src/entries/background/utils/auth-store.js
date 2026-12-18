// Per-session HMAC secret for authenticating panel-originated sensitive requests.
// Stored in chrome.storage.session (memory-only, TRUSTED_CONTEXTS by default so content
// scripts/pages cannot read it), keyed by sessionId. Never written to disk.
export const AUTH_SECRET_PREFIX = 'sealx-auth-secret:';

const toHex = (bytes) =>
    Array.from(new Uint8Array(bytes)).map((b) => b.toString(16).padStart(2, '0')).join('');

/**
 * @param {{get: Function, set: Function, remove: Function}} storageArea e.g. chrome.storage.session
 */
export const createAuthStore = (storageArea) => {
    const key = (sessionId) => `${AUTH_SECRET_PREFIX}${sessionId}`;
    return {
        /** Returns the existing secret for sessionId, or creates+stores a new 32-byte one (idempotent). */
        issue: async (sessionId) => {
            const existing = (await storageArea.get(key(sessionId)))?.[key(sessionId)];
            if (existing) return existing;
            const secret = toHex(crypto.getRandomValues(new Uint8Array(32)));
            await storageArea.set({ [key(sessionId)]: secret });
            return secret;
        },
        /** @returns the secret or null */
        get: async (sessionId) => (await storageArea.get(key(sessionId)))?.[key(sessionId)] ?? null,
        revoke: async (sessionId) => { await storageArea.remove(key(sessionId)); },
    };
};
