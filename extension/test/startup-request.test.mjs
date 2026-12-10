import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectStartupRequest, BUSINESS_TOPICS } from '../src/providers/startup-request.js';

const NOW = 1_700_000_000_000;
const fresh = (over = {}) => ({
  topic: 'bind-pk',
  header: { requestId: 'QN-1-1', tabId: 7, receivedAt: NOW - 1000 },
  ...over,
});

test('BUSINESS_TOPICS covers bind and sign topics', () => {
  assert.ok(BUSINESS_TOPICS.has('bind-pk'));
  assert.ok(BUSINESS_TOPICS.has('sign'));
  assert.ok(BUSINESS_TOPICS.has('batch-sign'));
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

test('rejects non-business topics', () => {
  const req = fresh({ topic: 'check-initialized' });
  assert.equal(selectStartupRequest(req, { now: NOW, activeTabId: 7 }), null);
});

test('rejects when request belongs to another tab', () => {
  assert.equal(selectStartupRequest(fresh(), { now: NOW, activeTabId: 9 }), null);
});

test('accepts when activeTabId is unknown (null)', () => {
  const req = fresh();
  assert.equal(selectStartupRequest(req, { now: NOW, activeTabId: null }), req);
});

test('rejects null request', () => {
  assert.equal(selectStartupRequest(null, { now: NOW, activeTabId: 7 }), null);
});
