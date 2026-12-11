// Pure identity helpers for the panel: figure out WHICH user/host a request is for,
// and decide whether the current session may serve it. Kept in plain JS for node tests.
/**
 * @param {any} req SealxRequest (may be partial)
 * @returns {{userId: string, host: string}}
 */
export const resolveRequestIdentity = (req) => {
    const p = req?.payload;
    const fromPayload = (p && typeof p === 'object') ? { userId: p.userId, host: p.host } : {};
    const header = req?.header ?? {};
    // `||` is intentional: an empty-string payload userId must fall back to the header.
    const rawUserId = fromPayload.userId || header.userId;
    return {
        userId: rawUserId == null ? '' : String(rawUserId),
        host: fromPayload.host || header.host || '',
    };
};

/**
 * @param {{host?: string, userId?: string|number, expire?: number} | null} session
 * @param {{userId?: string, host?: string}} identity
 * @param {number} now
 * @returns {boolean}
 */
export const isSessionMatch = (session, identity, now) => {
    if (!session || !(session.expire > now)) return false;
    if (!identity?.userId || !identity?.host) return false;
    return session.host === identity.host && String(session.userId) === String(identity.userId);
};
