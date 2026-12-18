import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkBindSession, checkSignSession } from '../src/entries/background/utils/bind-guard.js';

const NOW = 1_700_000_000_000;
const session = { host: 'a.com', userId: 'u1', expire: NOW + 60_000 };

test('allows matching, unexpired session', () => {
  assert.equal(checkBindSession(session, { host: 'a.com', userId: 'u1' }, NOW), null);
});
test('rejects missing session', () => {
  assert.equal(checkBindSession(null, { host: 'a.com', userId: 'u1' }, NOW), 'SESSION_EXPIRED');
});
test('rejects expired session', () => {
  assert.equal(checkBindSession({ ...session, expire: NOW - 1 }, { host: 'a.com', userId: 'u1' }, NOW), 'SESSION_EXPIRED');
});
test('rejects mismatched host or userId', () => {
  assert.equal(checkBindSession(session, { host: 'b.com', userId: 'u1' }, NOW), 'SESSION_MISMATCH');
  assert.equal(checkBindSession(session, { host: 'a.com', userId: 'u2' }, NOW), 'SESSION_MISMATCH');
});
test('rejects missing payload identity', () => {
  assert.equal(checkBindSession(session, {}, NOW), 'SESSION_MISMATCH');
});
test('fails closed when expire is missing or NaN', () => {
  assert.equal(checkBindSession({ host: 'a.com', userId: 'u1' }, { host: 'a.com', userId: 'u1' }, NOW), 'SESSION_EXPIRED');
  assert.equal(checkBindSession({ host: 'a.com', userId: 'u1', expire: NaN }, { host: 'a.com', userId: 'u1' }, NOW), 'SESSION_EXPIRED');
});
test('matches numeric payload userId against string session userId', () => {
  const s = { host: 'a.com', userId: '123', expire: NOW + 60_000 };
  assert.equal(checkBindSession(s, { host: 'a.com', userId: 123 }, NOW), null);
});
test('rejects null payload at the guard boundary', () => {
  assert.equal(checkBindSession(session, null, NOW), 'SESSION_MISMATCH');
});
test('host comparison is exact (case-sensitive)', () => {
  assert.equal(checkBindSession(session, { host: 'A.com', userId: 'u1' }, NOW), 'SESSION_MISMATCH');
});

// ---- checkSignSession: isomorphic to checkBindSession, used by the SIGN handler ----
test('checkSignSession allows matching, unexpired session', () => {
  const s = { host: 'a.com', userId: 'u1', expire: 9e15 };
  assert.equal(checkSignSession(s, { host: 'a.com', userId: 'u1' }, 0), null);
});
test('checkSignSession rejects mismatch (pure — same shape as bind)', () => {
  const s = { host: 'a.com', userId: 'u1', expire: 9e15 };
  assert.equal(checkSignSession(s, { host: 'b.com', userId: 'u1' }, 0), 'SESSION_MISMATCH');
  assert.equal(checkSignSession(s, { host: 'a.com', userId: 'u2' }, 0), 'SESSION_MISMATCH');
});
test('checkSignSession fails closed on missing/expired session', () => {
  assert.equal(checkSignSession(null, { host: 'a.com', userId: 'u1' }, 0), 'SESSION_EXPIRED');
  assert.equal(checkSignSession({ host: 'a.com', userId: 'u1', expire: -1 }, { host: 'a.com', userId: 'u1' }, 0), 'SESSION_EXPIRED');
});
test('checkSignSession matches numeric payload userId against string session userId', () => {
  const s = { host: 'a.com', userId: '123', expire: 9e15 };
  assert.equal(checkSignSession(s, { host: 'a.com', userId: 123 }, 0), null);
});
test('checkSignSession rejects missing identity', () => {
  assert.equal(checkSignSession({ host: 'a.com', userId: 'u1', expire: 9e15 }, {}, 0), 'SESSION_MISMATCH');
});
test('checkSignSession host comparison is exact (case-sensitive)', () => {
  const s = { host: 'a.com', userId: 'u1', expire: 9e15 };
  assert.equal(checkSignSession(s, { host: 'A.com', userId: 'u1' }, 0), 'SESSION_MISMATCH');
});
