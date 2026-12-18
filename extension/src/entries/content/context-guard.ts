// A content script outlives its own extension when that extension is reloaded or unloaded (the
// user hits Reload at chrome://extensions while a page stays open). From then on the old content
// script's `chrome.*` references point at a dead context: every call throws
// "Extension context invalidated" — and a bare `chrome.runtime.sendMessage(...)` throws SYNCHRONOUSLY,
// so a `.catch()` does NOT stop it becoming an Uncaught Error on the host page.
//
// This module is the single gate. Before touching `chrome.*`, call contextAlive(): it flips to dead
// on the first sign of an invalidated context, runs the registered detach hooks (disconnect the
// MutationObserver, drop the DOM/chrome listeners, stop the PIN relay) so the zombie script goes
// quiet, and thereafter every call is a no-op. The user recovers by reloading the page (which
// re-injects a fresh script against the new context).

let dead = false;

type Detach = () => void;
const detachHooks: Detach[] = [];

/** Register teardown to run once, at the moment the context is detected dead. */
export const onContextDead = (fn: Detach): void => {
    detachHooks.push(fn);
};

/**
 * True while the extension context is live. On the first failure it marks the context dead, runs
 * the detach hooks exactly once, and logs — so callers can simply bail with `if (!contextAlive()) return`.
 */
export const contextAlive = (): boolean => {
    if (dead) return false;
    try {
        // `chrome.runtime.id` is the extension id in a live context and is empty/throws once
        // invalidated; probing it is the canonical liveness test and mutates no state.
        if (!chrome?.runtime?.id) throw new Error('invalidated');
        return true;
    } catch {
        if (!dead) {
            dead = true;
            for (const fn of detachHooks) {
                try { fn(); } catch { /* best effort — never let teardown throw back into the page */ }
            }
            console.warn('[SealX] Extension context invalidated — content script detached. Reload the page to reconnect.');
        }
        return false;
    }
};

/**
 * Fire-and-forget message to the background. Returns false (having marked the context dead) if it
 * could not be delivered — the caller may use that to undo optimistic state (e.g. stop the PIN relay).
 */
export const safeSend = (message: Record<string, unknown>): boolean => {
    if (!contextAlive()) return false;
    try {
        const result = chrome.runtime.sendMessage(message);
        // Right after a reload the send can also reject asynchronously; swallow it so the page never
        // sees an Unhandled promise rejection either.
        if (result && typeof (result as Promise<unknown>).catch === 'function') {
            (result as Promise<unknown>).catch(() => { /* ignored by design */ });
        }
        return true;
    } catch {
        contextAlive(); // flip to dead + run detach hooks
        return false;
    }
};

/** The extension version, or '' if the context is gone. getManifest() throws after invalidation. */
export const getManifestVersion = (): string => {
    if (!contextAlive()) return '';
    try {
        return chrome.runtime.getManifest().version || '';
    } catch {
        contextAlive();
        return '';
    }
};
