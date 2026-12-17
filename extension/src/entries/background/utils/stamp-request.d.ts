import type { SealxRequest } from 'sealx-message';

/** Returns a shallow copy of `request` with a fresh `receivedAt` on its header. */
export declare const withReceivedAt: (request: SealxRequest, now: number) => SealxRequest;
