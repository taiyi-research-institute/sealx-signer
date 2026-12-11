import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveRequestIdentity, isSessionMatch, resolveBindIdentity } from '../src/providers/panel-identity.js';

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
test('bind page identity: payload beats header beats session', () => {
  assert.deepEqual(
    resolveBindIdentity({ payload: { userId: 'p', host: 'p.com' }, header: { userId: 'h', host: 'h.com' } }, { userId: 's', host: 's.com' }),
    { userId: 'p', host: 'p.com' },
  );
});
test('bind page identity: falls back to session when payload AND header are missing', () => {
  assert.deepEqual(
    resolveBindIdentity({ payload: undefined, header: undefined }, { userId: 's', host: 's.com' }),
    { userId: 's', host: 's.com' },
  );
  assert.deepEqual(
    resolveBindIdentity({ payload: {}, header: { userId: '', host: '' } }, { userId: 's', host: 's.com' }),
    { userId: 's', host: 's.com' },
  );
});
test('bind page identity: falls back to header when payload is empty but header present', () => {
  assert.deepEqual(
    resolveBindIdentity({ payload: {}, header: { userId: 'h', host: 'h.com' } }, { userId: 's', host: 's.com' }),
    { userId: 'h', host: 'h.com' },
  );
});
test('bind page identity: missing session and request yields empty identity', () => {
  assert.deepEqual(resolveBindIdentity(undefined, null), { userId: '', host: '' });
});
test('bind page identity: coerces numeric session userId to string', () => {
  assert.deepEqual(
    resolveBindIdentity({ payload: undefined, header: undefined }, { userId: 7, host: 's.com' }),
    { userId: '7', host: 's.com' },
  );
});
