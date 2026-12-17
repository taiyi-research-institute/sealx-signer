import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPanelOrigin, isPanelSender } from '../src/entries/background/utils/panel-origin.js';

const EXT_ORIGIN = 'chrome-extension://gifkocmfmnhpjhhmhnimbbojkledfppc';

// isPanelOrigin pins to this extension's own origin, read from chrome.runtime.getURL('').
// Stub it here (node has no extension context). Loaded lazily per call, so assignment after
// import is fine.
globalThis.chrome = { runtime: { getURL: () => `${EXT_ORIGIN}/` } };

test('panel-origin: an extension-page request is accepted', () => {
  assert.equal(isPanelOrigin({ header: { senderOrigin: `${EXT_ORIGIN}/src/entries/popup/index.html` } }), true);
});

test('panel-origin: an extension page is accepted even when it carries a tabId (side panel case)', () => {
  // The key regression: in the side panel chrome sets sender.tab, so the panel's own
  // message has a tabId. Origin must still classify it as the panel.
  assert.equal(
    isPanelOrigin({ header: { senderOrigin: `${EXT_ORIGIN}/src/entries/popup/index.html`, tabId: 241488697 } }),
    true,
  );
});

test('panel-origin: a content-forwarded page request is rejected', () => {
  assert.equal(isPanelOrigin({ header: { senderOrigin: 'https://evil.example/' } }), false);
  assert.equal(isPanelOrigin({ header: { senderOrigin: 'http://127.0.0.1:3000/' } }), false);
});

test('panel-origin: missing/empty senderOrigin fails closed', () => {
  assert.equal(isPanelOrigin({ header: {} }), false);
  assert.equal(isPanelOrigin({ header: { senderOrigin: '' } }), false);
  assert.equal(isPanelOrigin({ header: { tabId: 7 } }), false); // legacy tabId alone is NOT enough
  assert.equal(isPanelOrigin({}), false);
  assert.equal(isPanelOrigin(null), false);
  assert.equal(isPanelOrigin(undefined), false);
});

test('panel-origin: a FOREIGN extension origin is rejected (own-id pin)', () => {
  // The scheme alone is not enough: today no foreign chrome-extension:// sender can reach
  // onMessage at all (cross-extension traffic goes to onMessageExternal, unused here), but the
  // guard must not depend on that staying true.
  assert.equal(isPanelOrigin({ header: { senderOrigin: 'chrome-extension://anotherid/popup.html' } }), false);
  assert.equal(isPanelOrigin({ header: { senderOrigin: 'chrome-extension://gifkocmfmnhpjhhmhnimbbojkledfppc_evil/' } }), false);
  assert.equal(isPanelOrigin({ header: { senderOrigin: 'https://chrome-extension://gifkocmfmnhpjhhmhnimbbojkledfppc/' } }), false);
});

test('panel-origin: bare own origin (sender.origin form) is accepted', () => {
  assert.equal(isPanelOrigin({ header: { senderOrigin: EXT_ORIGIN } }), true);
  assert.equal(isPanelOrigin({ header: { senderOrigin: `${EXT_ORIGIN}/` } }), true);
});

test('panel-origin: fails closed when no extension context is available', () => {
  const saved = globalThis.chrome;
  globalThis.chrome = undefined;
  try {
    assert.equal(isPanelOrigin({ header: { senderOrigin: `${EXT_ORIGIN}/src/entries/popup/index.html` } }), false);
  } finally {
    globalThis.chrome = saved;
  }
});

// ---- isPanelSender: the guard for the raw onMessage control listeners ----
// These listeners get a chrome.runtime.MessageSender, not a SealxRequest. A web page can reach
// them through the content-script relay (which forwards ANY message), so verifying the sender's
// transport origin is what stops a page from force-logging-out a session or clearing the queue.

test('isPanelSender: an extension-page sender is accepted', () => {
  assert.equal(isPanelSender({ origin: EXT_ORIGIN }), true);
  assert.equal(isPanelSender({ url: `${EXT_ORIGIN}/src/entries/popup/index.html` }), true);
});

test('isPanelSender: a content-script-relayed page sender is rejected', () => {
  // background-messager stamps the PAGE's origin when a content script forwards the message.
  assert.equal(isPanelSender({ origin: 'https://evil.example' }), false);
  assert.equal(isPanelSender({ url: 'https://evil.example/page' }), false);
  assert.equal(isPanelSender({ origin: 'http://127.0.0.1:3000' }), false);
});

test('isPanelSender: a foreign extension origin is rejected (own-id pin)', () => {
  assert.equal(isPanelSender({ origin: 'chrome-extension://anotherid' }), false);
});

test('isPanelSender: missing/empty sender fails closed', () => {
  assert.equal(isPanelSender(null), false);
  assert.equal(isPanelSender(undefined), false);
  assert.equal(isPanelSender({}), false);
  assert.equal(isPanelSender({ origin: '' }), false);
});
