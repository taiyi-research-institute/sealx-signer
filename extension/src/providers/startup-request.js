// Pure decision helper: should the panel restore a cached request on startup instead of
// rendering Home? Kept out of the React provider so it is unit-testable.
export const BUSINESS_TOPICS = new Set(['bind-pk', 'sign', 'batch-sign']);

export const STARTUP_REQUEST_MAX_AGE_MS = 60_000;

const topicName = (req) => {
    const t = req?.topic;
    return typeof t === 'string' ? t : '';
};

/**
 * @param {any} req cached SealxRequest (may be null)
 * @param {{now: number, activeTabId: number | null | undefined}} opts `now` must be a
 *   finite number; `activeTabId` of null/undefined means the active tab is unknown.
 * @returns {any} the request if it should be restored, else null
 */
export const selectStartupRequest = (req, { now, activeTabId }) => {
    if (!req || !req.header) return null;
    if (!BUSINESS_TOPICS.has(topicName(req))) return null;
    const receivedAt = Number(req.header.receivedAt);
    if (!Number.isFinite(now) || !Number.isFinite(receivedAt) || Math.abs(now - receivedAt) > STARTUP_REQUEST_MAX_AGE_MS) return null;
    const reqTab = req.header.tabId;
    if (activeTabId != null && reqTab != null && reqTab !== activeTabId) return null;
    return req;
};
