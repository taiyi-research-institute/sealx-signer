// Tests for the pure auth-secret strip helper, which guarantees login() returns a
// secret-free session and hands the secret off separately. Run:
// node --test test/auth-secret-util.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripAuthSecret } from '../src/core/state/auth-secret-util.js';

test('strips authSecret and returns it separately', () => {
  const session = { sessionId: 's1', userId: 'u', host: 'h', authSecret: 'deadbeef' };
  const { session: only, authSecret } = stripAuthSecret(session);
  assert.equal(authSecret, 'deadbeef');
  assert.equal('authSecret' in only, false, 'stripped from session');
  assert.deepEqual(only, { sessionId: 's1', userId: 'u', host: 'h' });
  // original input is not mutated
  assert.equal(session.authSecret, 'deadbeef');
});

test('leaves session unchanged and returns null when no authSecret', () => {
  const session = { sessionId: 's2', userId: 'u', host: 'h' };
  const { session: only, authSecret } = stripAuthSecret(session);
  assert.equal(authSecret, null);
  assert.deepEqual(only, { sessionId: 's2', userId: 'u', host: 'h' });
});

test('returns null authSecret for non-object input', () => {
  for (const v of [null, undefined, 'str', 42, true]) {
    const { authSecret } = stripAuthSecret(v);
    assert.equal(authSecret, null);
  }
  assert.equal(stripAuthSecret(null).session, null);
  assert.equal(stripAuthSecret('str').session, 'str');
});

test('empty authSecret string is stripped and falsy (treated as absent by login())', () => {
  const { session: only, authSecret } = stripAuthSecret({ sessionId: 's3', authSecret: '' });
  assert.ok(!authSecret, 'empty string is falsy');
  assert.equal('authSecret' in only, false);
});
