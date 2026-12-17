import type { SealxRequest } from 'sealx-message';

/** Identity (userId/host) a request is for, with an empty-string fallback for either field. */
export interface RequestIdentity {
    userId: string;
    host: string;
}
/** Minimal session view the identity helpers need (userId may be numeric on legacy records). */
export type IdentitySession = { host?: string; userId?: string | number; expire?: number } | null | undefined;

export declare const resolveRequestIdentity: (req: SealxRequest | null | undefined) => RequestIdentity;
export declare const isSessionMatch: (
    session: IdentitySession,
    identity: Partial<RequestIdentity> | null | undefined,
    now: number,
) => boolean;
export declare const resolveBindIdentity: (
    req: SealxRequest | null | undefined,
    session: IdentitySession,
) => RequestIdentity;
