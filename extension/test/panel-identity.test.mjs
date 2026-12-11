import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveRequestIdentity, isSessionMatch } from '../src/providers/panel-identity.js';

test('resolves identity from payload first, then header', () => {
  const req = { payload: { userId: 'p', host: 'p.com' }, header: { userId: 'h', host: 'h.com' } };
  assert.deepEqual(resolveRequestIdentity(req), { userId: 'p', host: 'p.com' });
});
test('falls back to header identity when payload is a bare string', () => {
  const req = { payload: 'u1', header: { userId: 'u1', host: 'a.com' } };
  assert.deepEqual(resolveRequestIdentity(req), { userId: 'u1', host: 'a.com' });
});
test('isSessionMatch requires non-empty identity and exact host/userId', () => {
  const s = { host: 'a.com', userId: 'u1', expire: 9e15 };
  assert.equal(isSessionMatch(s, { host: 'a.com', userId: 'u1' }, 0), true);
  assert.equal(isSessionMatch(s, { host: 'a.com', userId: '' }, 0), false);
  assert.equal(isSessionMatch(s, { host: 'b.com', userId: 'u1' }, 0), false);
  assert.equal(isSessionMatch(null, { host: 'a.com', userId: 'u1' }, 0), false);
});
test('isSessionMatch fails closed on NaN / missing / expired expire', () => {
  const id = { host: 'a.com', userId: 'u1' };
  assert.equal(isSessionMatch({ host: 'a.com', userId: 'u1', expire: NaN }, id, 0), false);
  assert.equal(isSessionMatch({ host: 'a.com', userId: 'u1' }, id, 0), false);
  assert.equal(isSessionMatch({ host: 'a.com', userId: 'u1', expire: 5 }, id, 10), false);
});
test('isSessionMatch matches numeric session userId against string identity', () => {
  const s = { host: 'a.com', userId: 5, expire: 9e15 };
  assert.equal(isSessionMatch(s, { host: 'a.com', userId: '5' }, 0), true);
});
test('resolveRequestIdentity empty-string payload fields fall back to header', () => {
  const req = { payload: { host: '', userId: '' }, header: { host: 'h.com', userId: 'u1' } };
  assert.deepEqual(resolveRequestIdentity(req), { userId: 'u1', host: 'h.com' });
});
test('resolveRequestIdentity returns numeric payload userId as a string', () => {
  const req = { payload: { userId: 42, host: 'a.com' } };
  assert.deepEqual(resolveRequestIdentity(req), { userId: '42', host: 'a.com' });
});
