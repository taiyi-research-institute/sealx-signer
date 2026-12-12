// Transport-level origin check for sensitive handlers (LOGIN, SIGN, BIND_PK, PIN/secret ops).
//
// A request is truly from the extension panel only when it reached the background directly
// from an extension page (popup / side panel). Such messages carry NO `header.tabId`.
//
// Requests forwarded by a content script (i.e. anything that originated in a web page via
// window.postMessage) ALWAYS carry `header.tabId`: the BackgroundMessager stamps it from the
// real `chrome.runtime.MessageSender.tab` on receipt (background-messager.ts:63-64). A page
// cannot clear that field — it is set after the message leaves the page. Therefore presence
// of `tabId` reliably marks a page-origin request.
//
// NOTE: the `header.messagerId` / `header.sender` channel values ARE page-forgeable, so they
// cannot be used here; `tabId` is the only transport fact the page cannot fake.
/**
 * @param {{header?: {tabId?: number} | null}} req a SealxRequest (may be partial)
 * @returns {boolean} true only if the request has no transport tabId (genuine panel origin)
 */
export const isPanelOrigin = (req) => req?.header?.tabId == null;
