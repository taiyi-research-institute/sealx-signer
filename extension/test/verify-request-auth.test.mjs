import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyRequestAuth } from '../src/entries/background/utils/verify-request-auth.js';
import { buildAuthedRequest } from '../src/providers/request-auth.js';

const SECRET = 'ab'.repeat(32);
const mkDeps = (over = {}) => ({
  // Return the real secret for 'sess-old' too, so the stale-session test can only fail
  // at the session-binding check — not the no-secret branch (keeps the test discriminating).
  getSecret: async (sid) => (sid === 'sess-1' || sid === 'sess-old' ? SECRET : null),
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

test('the stale-session rejection is specifically due to session binding', async () => {
  const req = await mkReq('sess-old');
  // rejected when active session is sess-1:
  assert.equal(await verifyRequestAuth(req, mkDeps()), 'AUTH_INVALID');
  // accepted when the active session IS sess-old (proves binding is the discriminator).
  // Fresh seen Set so the second call is not blocked by replay.
  assert.equal(
    await verifyRequestAuth(req, { ...mkDeps({ getActiveSessionId: async () => 'sess-old' }), seen: new Set() }),
    null,
  );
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

test('records the requestId in the in-memory seen Set on success', async () => {
  const seen = new Set();
  const req = await mkReq();
  assert.equal(await verifyRequestAuth(req, { ...mkDeps(), seen }), null);
  assert.equal(seen.has('QN-1-1'), true);
});

test('rejects missing _auth', async () => {
  assert.equal(await verifyRequestAuth({ topic: 'sign', payload: {}, header: { requestId: 'r' } }, mkDeps()), 'AUTH_INVALID');
});

test('rejects when header is undefined', async () => {
  assert.equal(await verifyRequestAuth({ topic: 'sign', payload: {} }, mkDeps()), 'AUTH_INVALID');
});

test('rejects when _auth is not an object', async () => {
  const req = await mkReq();
  const tampered = { ...req, header: { ...req.header, _auth: 'x' } };
  assert.equal(await verifyRequestAuth(tampered, mkDeps()), 'AUTH_INVALID');
});

test('rejects when there is no active session', async () => {
  const req = await mkReq();
  assert.equal(await verifyRequestAuth(req, mkDeps({ getActiveSessionId: async () => null })), 'AUTH_INVALID');
});

test('rejects an expired issuedAt (older than the 60s skew window)', async () => {
  const req = await mkReq('sess-1', 1000);
  // now is 61s past issuedAt => stale
  assert.equal(await verifyRequestAuth(req, mkDeps({ now: () => 1000 + 61_000 })), 'AUTH_INVALID');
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
