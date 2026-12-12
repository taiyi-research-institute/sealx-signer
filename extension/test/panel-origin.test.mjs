import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPanelOrigin } from '../src/entries/background/utils/panel-origin.js';

test('panel-origin: a request with no tabId is accepted', () => {
  assert.equal(isPanelOrigin({ header: { requestId: 'r1' } }), true);
});

test('panel-origin: a content-forwarded request carries a tabId and is rejected', () => {
  assert.equal(isPanelOrigin({ header: { requestId: 'r1', tabId: 42 } }), false);
  assert.equal(isPanelOrigin({ header: { tabId: 0 } }), false); // 0 is a real tab id
});

test('panel-origin: a forged header without tabId cannot smuggle in one (page clears nothing that a content forward would keep)', () => {
  // A page posts window.postMessage without a tabId; the content script forwards it and the
  // BackgroundMessager stamps the real sender.tab.id, so by the time the handler runs tabId is
  // set. Here we model the already-stamped (page-origin) request -> rejected.
  assert.equal(isPanelOrigin({ header: { requestId: 'forged', tabId: 7 } }), false);
});

test('panel-origin: missing tabId is treated as panel origin (the panel shape)', () => {
  // The BackgroundMessager only dispatches messages that carry a header, and it always stamps
  // tabId on content-forwarded (page-origin) messages. So a header without tabId can only be a
  // direct extension-page message -> panel origin. tabId === 0 is a real tab (rejected above).
  assert.equal(isPanelOrigin({}), true);
  assert.equal(isPanelOrigin(null), true);
  assert.equal(isPanelOrigin(undefined), true);
});
