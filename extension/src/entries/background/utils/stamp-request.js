// Pure helper: return a copy of the request with a fresh receivedAt on its header.
// Cached requests are judged for freshness by extension/src/providers/startup-request.js;
// the background stamps every request it caches. Kept pure/testable (no chrome deps).
export const withReceivedAt = (request, now) => ({
    ...request,
    header: { ...request.header, receivedAt: now },
});
