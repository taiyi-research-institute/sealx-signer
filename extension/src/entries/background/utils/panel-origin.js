// Transport-level origin check for sensitive handlers (LOGIN, SIGN, BIND_PK, PIN/secret ops).
//
// A request is truly from the extension panel only when it was sent from an extension page
// belonging to THIS extension (popup / side panel / options), i.e. its transport origin is
// `chrome-extension://<our-id>[/...]`.
//
// The background stamps `header.senderOrigin` from the real chrome.runtime.MessageSender
// (sender.origin ?? sender.url) on receipt, unconditionally. That value is NOT forgeable by a
// web page:
//   - an extension page  -> senderOrigin = chrome-extension://<id>[/...]
//   - a page via content  -> senderOrigin = https://site/...   (content script relay)
// So checking it reliably distinguishes the panel from a page.
//
// NOTE: do NOT use `header.tabId` here. In the side panel, chrome attaches `sender.tab`
// (the active web tab), so the panel's OWN messages are also stamped with a tabId —
// making "tabId == null" false for legitimate panel requests. `senderOrigin` has no such
// ambiguity. Likewise `header.sender`/`messagerId` are page-forgeable and unusable.
//
// NOTE on the id pin: cross-extension and web-page messages are delivered to
// chrome.runtime.onMessageExternal, which this codebase never registers, so today no foreign
// `chrome-extension://` origin can reach a handler. Pinning our own id keeps that invariant
// true even if an onMessageExternal bridge is ever added, and makes the check self-describing.
/**
 * @returns {string} `chrome-extension://<id>/`, or '' when no extension context is available.
 */
const ownOrigin = () => {
    try {
        return chrome?.runtime?.getURL?.('') || '';
    } catch {
        // Extension context unavailable/invalidated: no origin can be trusted.
        return '';
    }
};
/**
 * @param {{header?: {senderOrigin?: string, tabId?: number} | null}} req a SealxRequest (may be partial)
 * @returns {boolean} true only if the request came from this extension's own pages
 */
export const isPanelOrigin = (req) => {
    const origin = req?.header?.senderOrigin;
    if (typeof origin !== 'string' || origin === '') return false;
    const self = ownOrigin();
    if (self === '') return false; // fail closed: cannot identify our own origin
    // sender.origin is `chrome-extension://<id>` (no trailing slash); sender.url adds a path.
    return origin === self.slice(0, -1) || origin.startsWith(self);
};

/**
 * The same check for a RAW `chrome.runtime.MessageSender` — used by the background's
 * `chrome.runtime.onMessage` control listeners, which receive a MessageSender, not a SealxRequest.
 * A message forwarded by a web page through the content script carries that PAGE's origin
 * (background-messager stamps `sender.origin ?? sender.url`); our own panel/options pages carry the
 * extension origin. Returns false (fail closed) when there is no usable origin.
 * @param {{origin?: string, url?: string} | null | undefined} sender
 * @returns {boolean} true only if the sender is one of this extension's own pages
 */
export const isPanelSender = (sender) => {
    const origin = sender?.origin || sender?.url;
    if (typeof origin !== 'string' || origin === '') return false;
    const self = ownOrigin();
    if (self === '') return false;
    return origin === self.slice(0, -1) || origin.startsWith(self);
};
