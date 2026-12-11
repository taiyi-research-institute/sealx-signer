import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyRequestAuth } from '../src/entries/background/utils/verify-request-auth.js';
import { buildAuthedRequest } from '../src/providers/request-auth.js';

const SECRET = 'ab'.repeat(32);
const mkDeps = (over = {}) => ({
  getSecret: async (sid) => (sid === 'sess-1' ? SECRET : null),
  getActiveSessionId: async () => 'sess-1',
  now: () => 1000,
  seen: new Set(),
  ...over,
});

const mkReq = async (sessionId = 'sess-1', now = 1000, headerExtra = {}) => {
  const request = { topic: 'sign', payload: { x: 1 }, header: { requestId: 'QN-1-1', ...headerExtra } };
  const authed = await buildAuthedRequest(request, { secret: SECRET, sessionId, now });
  return authed; // header._auth present
};

test('returns null for a valid, current-session, unseen auth', async () => {
  const req = await mkReq();
  assert.equal(await verifyRequestAuth(req, mkDeps()), null);
});

test('rejects when _auth.sessionId is not the ACTIVE session (stale session)', async () => {
  const req = await mkReq('sess-old'); // signed for old session
  assert.equal(await verifyRequestAuth(req, mkDeps()), 'AUTH_INVALID');
});

test('rejects unknown session (no secret)', async () => {
  const req = await mkReq('sess-x');
  assert.equal(await verifyRequestAuth(req, mkDeps({ getActiveSessionId: async () => 'sess-x' })), 'AUTH_INVALID');
});

test('rejects replay of the same requestId', async () => {
  const seen = new Set();
  const req = await mkReq();
  const deps = { ...mkDeps(), seen };
  assert.equal(await verifyRequestAuth(req, deps), null);
  assert.equal(await verifyRequestAuth(req, deps), 'AUTH_INVALID'); // now seen
});

test('rejects missing _auth', async () => {
  assert.equal(await verifyRequestAuth({ topic: 'sign', payload: {}, header: { requestId: 'r' } }, mkDeps()), 'AUTH_INVALID');
});

test('rejects when _auth.requestId disagrees with header.requestId', async () => {
  const req = await mkReq();
  const tampered = { ...req, header: { ...req.header, requestId: 'different' } };
  assert.equal(await verifyRequestAuth(tampered, mkDeps()), 'AUTH_INVALID');
});

test('rejects a tampered payload', async () => {
  const req = await mkReq();
  const tampered = { ...req, payload: { x: 2 } };
  assert.equal(await verifyRequestAuth(tampered, mkDeps()), 'AUTH_INVALID');
});
