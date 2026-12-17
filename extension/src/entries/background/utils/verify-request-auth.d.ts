import type { SealxRequest } from 'sealx-message';

export declare const verifyRequestAuth: (
    request: SealxRequest,
    deps: {
        getSecret: (sessionId: string) => Promise<string | null>;
        getActiveSessionId: () => Promise<string | null>;
        now: () => number;
        seen: Set<string>;
    },
) => Promise<null | 'AUTH_INVALID'>;
