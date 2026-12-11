// In-memory-only holder for the per-session HMAC secret. NEVER persisted (not in
// zustand persist, not in chrome.storage). Lives only for the popup's lifetime.
let authSecret: string | null = null;

export const setAuthSecret = (secret: string | null) => { authSecret = secret; };
export const getAuthSecret = (): string | null => authSecret;
export const clearAuthSecret = () => { authSecret = null; };
