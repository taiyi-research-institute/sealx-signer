// Durable anti-replay store for panel-originated sensitive requests. The MV3 service
// worker is torn down after ~30s idle, so an in-memory Set alone lets a captured request
// be replayed across a SW restart within the 60s freshness window. This persists nonces
// in chrome.storage.session (memory-backed, TRUSTED_CONTEXTS-only — never on disk),
// mirroring the auth-secret store's threat model.
//
// One key holds `{ [requestId]: issuedAt }`. Entries older than MAX_SKEW_MS are pruned on
// load and on every add, so the store is naturally bounded by the freshness window.
export const AUTH_NONCE_KEY = 'sealx-auth-nonces';
// Must match MAX_SKEW_MS in auth.js: a nonce older than this can never pass
// verifyAuthSignature's freshness check, so it is safe to drop.
export const NONCE_MAX_AGE_MS = 60_000;

const readMap = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const isFresh = (issuedAt, now) => Number.isFinite(issuedAt) && now - issuedAt <= NONCE_MAX_AGE_MS;
const pruneMap = (map, now) => {
    const out = {};
    for (const [id, issuedAt] of Object.entries(map)) {
        if (isFresh(issuedAt, now)) out[id] = issuedAt;
    }
    return out;
};

/**
 * @param {{get: Function, set: Function, remove?: Function}} storageArea e.g. chrome.storage.session
 */
export const createNonceStore = (storageArea) => {
    const read = async () => readMap((await storageArea.get(AUTH_NONCE_KEY))?.[AUTH_NONCE_KEY]);

    return {
        /** Persisted, non-expired nonces ({ [requestId]: issuedAt }), pruned at `now`. */
        load: async (now) => pruneMap(await read(), now),
        /** True when `requestId` is recorded and still fresh at `now`. */
        has: async (requestId, now) => {
            if (!requestId) return false;
            const map = await read();
            return isFresh(map[requestId], now);
        },
        /**
         * Record a consumed requestId. Prunes expired entries first. No-op for a missing id.
         */
        add: async (requestId, issuedAt, now) => {
            if (!requestId) return;
            const map = pruneMap(await read(), now);
            map[requestId] = Number.isFinite(issuedAt) ? issuedAt : now;
            await storageArea.set({ [AUTH_NONCE_KEY]: map });
        },
        /** Drop entries older than the freshness window. */
        prune: async (now) => {
            const map = await read();
            const pruned = pruneMap(map, now);
            if (Object.keys(pruned).length !== Object.keys(map).length) {
                await storageArea.set({ [AUTH_NONCE_KEY]: pruned });
            }
        },
        /**
         * Set of non-expired ids at `now` — the `Set<string>` contract that
         * verifyAuthSignature consumes via `seen.has(id)`. Hydrated from storage so a
         * nonce recorded by a prior SW lifetime still blocks a replay.
         */
        asSet: async (now) => new Set(Object.keys(pruneMap(await read(), now))),
    };
};
