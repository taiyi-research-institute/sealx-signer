// Per-session auth-secret store tests — pure module, no chrome/DOM dependency.
// Run: node --test test/auth-store.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAuthStore, AUTH_SECRET_PREFIX } from '../src/entries/background/utils/auth-store.js';

const makeStorage = () => {
  const m = new Map();
  const area = {
    get: async (k) => (m.has(k) ? { [k]: m.get(k) } : {}),
    set: async (o) => { for (const [k, v] of Object.entries(o)) m.set(k, v); },
    remove: async (k) => { for (const key of [].concat(k)) m.delete(key); },
  };
  return { area, m };
};

test('issues and returns a 32-byte hex secret per sessionId', async () => {
  const { area } = makeStorage();
  const store = createAuthStore(area);
  const s1 = await store.issue('sess-1');
  const s2 = await store.issue('sess-1');
  assert.match(s1, /^[0-9a-f]{64}$/);
  assert.equal(s1, s2, 'idempotent for same sessionId');
  assert.equal(await store.get('sess-1'), s1);
});

test('secrets are isolated by sessionId', async () => {
  const { area } = makeStorage();
  const store = createAuthStore(area);
  const a = await store.issue('sess-a');
  const b = await store.issue('sess-b');
  assert.notEqual(a, b);
  assert.equal(await store.get('sess-a'), a);
});

test('revoke removes the secret', async () => {
  const { area } = makeStorage();
  const store = createAuthStore(area);
  await store.issue('s');
  await store.revoke('s');
  assert.equal(await store.get('s'), null);
});

test('keys are namespaced with the auth-secret prefix', async () => {
  const { area, m } = makeStorage();
  const store = createAuthStore(area);
  await store.issue('sess-x');
  assert.ok(m.has(`${AUTH_SECRET_PREFIX}sess-x`));
});
