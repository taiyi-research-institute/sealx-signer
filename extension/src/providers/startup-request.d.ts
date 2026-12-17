import type { SealxRequest } from 'sealx-message';

/** Topics that must restore the panel onto their routed surface instead of Home. */
export declare const BUSINESS_TOPICS: Set<string>;
/** A cached request older than this (ms) is treated as stale and not restored. */
export declare const STARTUP_REQUEST_MAX_AGE_MS: number;
export declare const selectStartupRequest: (
    req: SealxRequest | null,
    opts: { now: number; activeTabId: number | null | undefined },
) => SealxRequest | null;
