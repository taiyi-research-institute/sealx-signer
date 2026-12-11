// Panel-side: attach an HMAC auth envelope to a sensitive request. The envelope rides
// on the request HEADER (request.header._auth) so it survives the messager transport.
// Reuses the shared auth primitives (auth.js) so signer and verifier agree.
import { buildAuthBody, computeSignature } from '../entries/background/utils/auth.js';

/**
 * @param {any} request SealxRequest-like: needs .topic, .payload, .header.requestId
 * @param {{secret: string, sessionId: string, now: number}} opts
 * @returns {Promise<any>} request copy with header._auth (or the original if the secret is invalid)
 */
export const buildAuthedRequest = async (request, { secret, sessionId, now }) => {
    const requestId = request.header?.requestId;
    const body = buildAuthBody({ topic: request.topic, payload: request.payload, requestId, issuedAt: now });
    const sig = await computeSignature(secret, body);
    if (!sig) return request; // invalid/absent secret — caller decides (Task 10 skips attaching)
    return { ...request, header: { ...request.header, _auth: { sessionId, issuedAt: now, requestId, sig } } };
};
