/** Rust-style guard failure codes; `null` means the operation is allowed. */
export type SessionGuardError = 'SESSION_EXPIRED' | 'SESSION_MISMATCH';

export declare const checkBindSession: (
    session: { host?: string; userId?: string | number; expire?: number } | null | undefined,
    payload: { host?: string; userId?: string | number } | null | undefined,
    now: number,
) => SessionGuardError | null;

export declare const checkSignSession: (
    session: { host?: string; userId?: string | number; expire?: number } | null | undefined,
    payload: { host?: string; userId?: string | number } | null | undefined,
    now: number,
) => SessionGuardError | null;
