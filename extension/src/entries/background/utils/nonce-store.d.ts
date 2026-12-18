/** Storage area shape (chrome.storage.session or a test stub). */
export interface NonceStorageArea {
    get(key: string): Promise<Record<string, unknown>>;
    set(items: Record<string, unknown>): Promise<void>;
    remove?(key: string): Promise<void>;
}

export declare const AUTH_NONCE_KEY: string;
/** Must match MAX_SKEW_MS in auth.js: older nonces can never pass the freshness check. */
export declare const NONCE_MAX_AGE_MS: number;

export interface NonceStore {
    /** Persisted, non-expired nonces ({ [requestId]: issuedAt }), pruned at `now`. */
    load(now: number): Promise<Record<string, number>>;
    has(requestId: string | undefined, now: number): Promise<boolean>;
    add(requestId: string | undefined, issuedAt: number | undefined, now: number): Promise<void>;
    prune(now: number): Promise<void>;
    /** Set of non-expired requestIds — the `seen` contract verifyAuthSignature consumes. */
    asSet(now: number): Promise<Set<string>>;
}

export declare const createNonceStore: (storageArea: NonceStorageArea) => NonceStore;
