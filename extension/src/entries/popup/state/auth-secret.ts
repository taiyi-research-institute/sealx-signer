// In-memory-only holder for the per-session HMAC secret. NEVER persisted (not in
// zustand persist, not in chrome.storage). Lives only for the popup's lifetime.
// Bound to its sessionId so a signed request carries the session that owns the
// secret (and a stale secret from a previous account is never paired with the
// current ambient session).
export interface HeldAuth { sessionId: string; secret: string }
let held: HeldAuth | null = null;

export const setAuthSecret = (secret: string | null, sessionId: string) => {
    held = secret ? { sessionId, secret } : null;
};
export const getAuthSecret = (): HeldAuth | null => held;
export const clearAuthSecret = () => { held = null; };
