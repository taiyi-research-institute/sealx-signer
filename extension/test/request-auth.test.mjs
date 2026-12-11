import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAuthedRequest } from '../src/providers/request-auth.js';
import { buildAuthBody, computeSignature } from '../src/entries/background/utils/auth.js';

test('attaches _auth to the header with sessionId/issuedAt/requestId/sig', async () => {
  const secret = 'ab'.repeat(32);
  const out = await buildAuthedRequest(
    { topic: 'sign', payload: { x: 1 }, header: { requestId: 'QN-1-1' } },
    { secret, sessionId: 'sess-1', now: 123 },
  );
  const a = out.header._auth;
  assert.equal(a.sessionId, 'sess-1');
  assert.equal(a.issuedAt, 123);
  assert.equal(a.requestId, 'QN-1-1');
  assert.match(a.sig, /^[0-9a-f]{64}$/);
});

test('signature verifies against the shared verifier body', async () => {
  const secret = 'cd'.repeat(32);
  const out = await buildAuthedRequest(
    { topic: 'bind-pk', payload: { userId: 'u', host: 'a.com' }, header: { requestId: 'R-2' } },
    { secret, sessionId: 's', now: 1000 },
  );
  const expected = await computeSignature(secret, buildAuthBody({ topic: 'bind-pk', payload: { userId: 'u', host: 'a.com' }, requestId: 'R-2', issuedAt: 1000 }));
  assert.equal(out.header._auth.sig, expected);
});

test('invalid secret leaves the request unmodified (no _auth)', async () => {
  const out = await buildAuthedRequest(
    { topic: 'sign', payload: { x: 1 }, header: { requestId: 'z' } },
    { secret: 'not-hex', sessionId: 's', now: 1 },
  );
  assert.equal(out.header._auth, undefined);
});
