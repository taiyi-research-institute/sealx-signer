// Default-deny intake policy for the background's message handlers.
//
// WHY THIS EXISTS
// The transport guard (`isPanelOrigin`) is applied per handler, while the content-script
// relay forwards ANY message that carries a `header` — there is no topic filter on that path
// (see packages/sealx-message/src/messager/content-messager.ts). So an unguarded topic is
// reachable by every website the user visits, by default. That default is inverted here:
// a topic is page-reachable only if it is listed below, and adding a topic to this list is an
// explicit security decision (attacker-controlled input, no user gesture, from any origin).
//
// Panel-only topics (LOGIN, SIGN, BIND_PK, PK_HEX, INITIALIZE, IMPORT_KEY, RESET_PIN,
// CHECK_PIN, KEY_MIGRATE, VERIFY_TEMP_CODE, screen-timer reads/writes, session checks) are
// deliberately NOT listed; their handlers must still call `isTopicAllowed`/`isPanelOrigin`
// themselves because SIGN/BIND_PK need a specific rejection shape (signingFailure).
import { isPanelOrigin } from './panel-origin.js';

/**
 * The complete set of topics a web page may reach through the content-script bridge.
 * Keep this list minimal and auditable: every entry is a page-facing API.
 *   - connect: the SDK entry point. Values arriving from a page are re-bound to the
 *     transport host (see `hostFromTransport`), so listing it here does not let a page
 *     act on another site's session.
 *   - close: closes the panel for the sender's own tab only — `header.tabId` is
 *     overwritten from `sender.tab` on receipt, so a page cannot target another tab.
 *   - check-initialized: a single boolean (is a wallet set up at all). No key material,
 *     no address, and it is what the inpage button-rendering flow needs to decide state.
 * Values are the runtime strings of `SealxTopic` (packages/sealx-message/src/enums).
 *
 * A frozen ARRAY, not a frozen Set: Object.freeze() does not seal a Set's elements (its
 * entries live in internal slots), so `PAGE_PUBLIC_TOPICS.add(...)` would silently widen the
 * page-facing surface at runtime. Freezing an array makes tampering throw instead.
 * @type {readonly string[]}
 */
export const PAGE_PUBLIC_TOPICS = Object.freeze(['connect', 'close', 'check-initialized']);

/** @param {string} topic */
export const isPagePublicTopic = (topic) => PAGE_PUBLIC_TOPICS.includes(topic);

/**
 * True when `req` may be served for `topic`: either the topic is an intentional page-facing
 * API, or the request came from this extension's own panel.
 * @param {string} topic
 * @param {{header?: {senderOrigin?: string, tabId?: number} | null}} req
 * @returns {boolean}
 */
export const isTopicAllowed = (topic, req) => isPagePublicTopic(topic) || isPanelOrigin(req);
