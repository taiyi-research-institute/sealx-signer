export declare const MIN_SESSION_TIMEOUT_MINUTES: number;
export declare const MAX_SESSION_TIMEOUT_MINUTES: number;
export declare const MAX_USER_ID_LENGTH: number;
export declare const MAX_TITLE_LENGTH: number;

export type SessionTimeoutResult = { ok: true; minutes: number } | { ok: false; reason: string };
export type UserIdResult = { ok: true; userId: string } | { ok: false; reason: string };

export declare const normalizeSessionTimeout: (value: unknown) => SessionTimeoutResult;
/** Read-side healing for a stored timeout; `fallback` is the call site's historical default. */
export declare const clampSessionTimeout: (value: unknown, fallback?: number) => number;
/** '' means "the transport carries no usable web host" — callers must fail closed on ''. */
export declare const hostFromTransport: (senderOrigin: unknown) => string;
export declare const normalizeUserId: (value: unknown) => UserIdResult;
export declare const normalizeSiteTitle: (value: unknown) => string;
