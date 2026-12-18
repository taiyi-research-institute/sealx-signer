// Durable anti-replay store tests — pure module, no chrome/DOM dependency.
// Run: node --test test/nonce-store.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNonceStore, AUTH_NONCE_KEY, NONCE_MAX_AGE_MS } from '../src/entries/background/utils/nonce-store.js';

const makeStorage = () => {
  const m = new Map();
  const area = {
    get: async (k) => (m.has(k) ? { [k]: m.get(k) } : {}),
    set: async (o) => { for (const [k, v] of Object.entries(o)) m.set(k, structuredClone(v)); },
    remove: async (k) => { for (const key of [].concat(k)) m.delete(key); },
  };
  return { area, m };
};

test('load returns an empty map when nothing is stored', async () => {
  const { area } = makeStorage();
  const store = createNonceStore(area);
  assert.deepEqual(await store.load(1000), {});
  assert.equal(await store.has('nope', 1000), false);
});

test('add then has (and load) reports the recorded nonce', async () => {
  const { area, m } = makeStorage();
  const store = createNonceStore(area);
  await store.add('QN-1', 1000, 1000);
  assert.equal(await store.has('QN-1', 1000), true);
  assert.deepEqual(await store.load(1000), { 'QN-1': 1000 });
  // stored under the single namespaced key
  assert.ok(m.has(AUTH_NONCE_KEY));
});

test('has ignores a missing/unknown id', async () => {
  const { area } = makeStorage();
  const store = createNonceStore(area);
  assert.equal(await store.has('ghost', 1000), false);
  assert.equal(await store.has(undefined, 1000), false);
});

test('prune drops entries older than the freshness window', async () => {
  const { area } = makeStorage();
  const store = createNonceStore(area);
  await store.add('old', 1000, 1000);
  await store.add('fresh', 50_000, 50_000);
  // 70s after 'old' — both still under 60s of age relative to their own now? check via load at a later now.
  const later = 1000 + NONCE_MAX_AGE_MS + 1;
  const loaded = await store.load(later); // only 'fresh' (50s old? no: later-fresh = 20s ago) survives
  assert.deepEqual(loaded, { fresh: 50_000 });
  assert.equal(await store.has('old', later), false);
  assert.equal(await store.has('fresh', later), true);
});

test('add prunes expired entries from the persisted map', async () => {
  const { area } = makeStorage();
  const store = createNonceStore(area);
  await store.add('old', 1000, 1000);
  // a second add 61s later must not leave the expired 'old' behind
  const now = 1000 + NONCE_MAX_AGE_MS + 1;
  await store.add('new', now, now);
  assert.deepEqual(await store.load(now), { new: now });
});

test('prune persists removal atomically', async () => {
  const { area } = makeStorage();
  const store = createNonceStore(area);
  await store.add('old', 1000, 1000);
  const now = 1000 + NONCE_MAX_AGE_MS + 1;
  await store.prune(now);
  assert.deepEqual(await store.load(now), {});
});

test('asSet returns non-expired ids as a Set', async () => {
  const { area } = makeStorage();
  const store = createNonceStore(area);
  await store.add('a', 1000, 1000);
  await store.add('b', 1000, 1000);
  const set = await store.asSet(1000);
  assert.ok(set instanceof Set);
  assert.deepEqual([...set].sort(), ['a', 'b']);
});

test('nonces survive across two store instances on the same area (SW-restart proxy)', async () => {
  const { area } = makeStorage();
  const before = createNonceStore(area);
  await before.add('QN-1', 1000, 1000);
  // Simulate an MV3 SW restart: a brand-new store instance shares only the storage area.
  const after = createNonceStore(area);
  assert.equal(await after.has('QN-1', 1000), true, 'nonce persisted across instance');
  assert.ok((await after.asSet(1000)).has('QN-1'));
});
