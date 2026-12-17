/** Storage area shape (chrome.storage.session or a test stub). */
export interface AuthSecretStorageArea {
    get(key: string): Promise<Record<string, unknown>>;
    set(items: Record<string, unknown>): Promise<void>;
    remove(key: string): Promise<void>;
}

export declare const AUTH_SECRET_PREFIX: string;

export interface AuthSecretStore {
    /** Existing secret for the session, or a freshly created 32-byte hex one (idempotent). */
    issue(sessionId: string): Promise<string>;
    get(sessionId: string): Promise<string | null>;
    revoke(sessionId: string): Promise<void>;
}

export declare const createAuthStore: (storageArea: AuthSecretStorageArea) => AuthSecretStore;
