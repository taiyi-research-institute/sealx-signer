import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SealxTopic } from 'sealx-message';
import { selectStartupRequest, BUSINESS_TOPICS } from '../src/providers/startup-request.js';
import { withReceivedAt } from '../src/entries/background/utils/stamp-request.js';

const NOW = 1_700_000_000_000;
const fresh = (over = {}) => ({
  topic: 'bind-pk',
  header: { requestId: 'QN-1-1', tabId: 7, receivedAt: NOW - 1000 },
  ...over,
});

test('BUSINESS_TOPICS covers bind and sign topics', () => {
  // Enum-based so a drift in sealx-message's topic values fails this test.
  assert.ok(BUSINESS_TOPICS.has(SealxTopic.BIND_PK));
  assert.ok(BUSINESS_TOPICS.has(SealxTopic.SIGN));
  assert.ok(BUSINESS_TOPICS.has(SealxTopic.BATCH_SIGN));
});

test('returns the request when fresh, business-topic, tab matches', () => {
  const req = fresh();
  assert.equal(selectStartupRequest(req, { now: NOW, activeTabId: 7 }), req);
});

test('rejects stale requests (older than maxAge)', () => {
  const req = fresh();
  req.header.receivedAt = NOW - 61_000;
  assert.equal(selectStartupRequest(req, { now: NOW, activeTabId: 7 }), null);
});

test('accepts a request exactly at the maxAge boundary', () => {
  const req = fresh();
  req.header.receivedAt = NOW - 60_000;
  assert.equal(selectStartupRequest(req, { now: NOW, activeTabId: 7 }), req);
});

test('accepts a future-stamped request within maxAge', () => {
  const req = fresh();
  req.header.receivedAt = NOW + 1_000;
  assert.equal(selectStartupRequest(req, { now: NOW, activeTabId: 7 }), req);
});

test('rejects a future-stamped request beyond maxAge', () => {
  const req = fresh();
  req.header.receivedAt = NOW + 61_000;
  assert.equal(selectStartupRequest(req, { now: NOW, activeTabId: 7 }), null);
});

test('rejects a missing or non-numeric receivedAt', () => {
  const missing = fresh({ header: { requestId: 'QN-1-1', tabId: 7 } });
  assert.equal(selectStartupRequest(missing, { now: NOW, activeTabId: 7 }), null);
  const nonNumeric = fresh({ header: { requestId: 'QN-1-1', tabId: 7, receivedAt: 'abc' } });
  assert.equal(selectStartupRequest(nonNumeric, { now: NOW, activeTabId: 7 }), null);
});

test('rejects a non-finite now', () => {
  assert.equal(selectStartupRequest(fresh(), { now: NaN, activeTabId: 7 }), null);
});

test('rejects non-business topics', () => {
  const req = fresh({ topic: SealxTopic.CHECK_INITIALIZED });
  assert.equal(selectStartupRequest(req, { now: NOW, activeTabId: 7 }), null);
});

test('rejects when request belongs to another tab', () => {
  assert.equal(selectStartupRequest(fresh(), { now: NOW, activeTabId: 9 }), null);
});

test('accepts when activeTabId is unknown (null)', () => {
  const req = fresh();
  assert.equal(selectStartupRequest(req, { now: NOW, activeTabId: null }), req);
});

test('accepts when request tab is unknown (null/undefined)', () => {
  const nullTab = fresh({ header: { requestId: 'QN-1-1', tabId: null, receivedAt: NOW - 1000 } });
  assert.equal(selectStartupRequest(nullTab, { now: NOW, activeTabId: 7 }), nullTab);
  const undefTab = fresh({ header: { requestId: 'QN-1-1', receivedAt: NOW - 1000 } });
  assert.equal(selectStartupRequest(undefTab, { now: NOW, activeTabId: 7 }), undefTab);
});

test('rejects null request', () => {
  assert.equal(selectStartupRequest(null, { now: NOW, activeTabId: 7 }), null);
});

test('withReceivedAt stamps a fresh copy without mutating the original', () => {
  const req = fresh({ header: { requestId: 'QN-1-1', tabId: 7 } });
  const stamped = withReceivedAt(req, NOW);
  assert.equal(stamped.header.receivedAt, NOW);
  assert.equal(stamped.topic, req.topic);
  assert.equal(req.header.receivedAt, undefined, 'original not mutated');
  // and the selector now accepts the stamped copy
  assert.equal(selectStartupRequest(stamped, { now: NOW, activeTabId: 7 }), stamped);
});
