// Pure guard for the BIND_PK handler: only bind a public key for the identity that
// currently holds an unexpired session. Returns null when the bind is allowed.
/**
 * @param {{host?: string, userId?: string|number, expire?: number} | null} session
 * @param {{host?: string, userId?: string|number} | null} payload
 * @param {number} now
 * @returns {null | 'SESSION_EXPIRED' | 'SESSION_MISMATCH'}
 */
export const checkBindSession = (session, payload, now) => {
    if (!session || !(session.expire > now)) return 'SESSION_EXPIRED';
    if (!payload?.userId || !payload?.host) return 'SESSION_MISMATCH';
    if (session.host !== payload.host || String(session.userId) !== String(payload.userId)) return 'SESSION_MISMATCH';
    return null;
};

// Pure guard for the SIGN handler: the request identity must match the live session
// BEFORE the handler mutates any identity slot. Kept as an explicit function (not an
// alias) so a future SIGN-only divergence is easy to reason about. Returns null when
// the SIGN identity matches the live session.
/**
 * @param {{host?: string, userId?: string|number, expire?: number} | null} session
 * @param {{host?: string, userId?: string|number} | null} payload
 * @param {number} now
 * @returns {null | 'SESSION_EXPIRED' | 'SESSION_MISMATCH'}
 */
export const checkSignSession = (session, payload, now) => {
    if (!session || !(session.expire > now)) return 'SESSION_EXPIRED';
    if (!payload?.userId || !payload?.host) return 'SESSION_MISMATCH';
    if (session.host !== payload.host || String(session.userId) !== String(payload.userId)) return 'SESSION_MISMATCH';
    return null;
};
