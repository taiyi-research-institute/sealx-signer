import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkBindSession } from '../src/entries/background/utils/bind-guard.js';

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
