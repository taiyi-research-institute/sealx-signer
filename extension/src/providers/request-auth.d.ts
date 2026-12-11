export interface AuthEnvelope { sessionId: string; issuedAt: number; requestId: string; sig: string }
export interface AuthedRequest<H = { requestId?: string; _auth?: AuthEnvelope }> { header: H; topic: string; payload: unknown; [k: string]: unknown }
export declare const buildAuthedRequest: <R extends { topic: string; payload: unknown; header: { requestId?: string; [k: string]: unknown } }>(
    request: R,
    opts: { secret: string; sessionId: string; now: number },
) => Promise<R & { header: R['header'] & { _auth?: AuthEnvelope } }>
