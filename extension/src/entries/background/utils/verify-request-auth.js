// Verify the panel's HMAC auth envelope on a sensitive request. Returns null when the
// request is authentically signed FOR THE CURRENTLY ACTIVE SESSION; else 'AUTH_INVALID'.
import { buildAuthBody, verifyAuthSignature } from './auth.js';

/**
 * @param {any} request SealxRequest; reads request.header._auth
 * @param {{
 *   getSecret: (sessionId: string) => Promise<string | null>,
 *   getActiveSessionId: () => Promise<string | null>,
 *   now: () => number,
 *   seen: Set<string>,
 * }} deps
 * @returns {Promise<null | 'AUTH_INVALID'>}
 */
export const verifyRequestAuth = async (request, { getSecret, getActiveSessionId, now, seen }) => {
    const auth = request?.header?._auth;
    if (!auth?.sessionId || !auth?.requestId) return 'AUTH_INVALID';
    // The signature must be for the session that currently owns the operation.
    const activeSessionId = await getActiveSessionId();
    if (!activeSessionId || auth.sessionId !== activeSessionId) return 'AUTH_INVALID';
    // requestId must match the transported header (the signed body commits to it).
    if (auth.requestId !== request.header?.requestId) return 'AUTH_INVALID';
    const secret = await getSecret(auth.sessionId);
    if (!secret) return 'AUTH_INVALID';
    const body = buildAuthBody({
        topic: request.topic,
        payload: request.payload,
        requestId: auth.requestId,
        issuedAt: auth.issuedAt,
    });
    // verifyAuthSignature checks sig format, freshness (60s skew), replay (seen), and adds
    // auth.requestId to `seen` on success.
    return await verifyAuthSignature({ secret, body, auth, now: now(), seen });
};
