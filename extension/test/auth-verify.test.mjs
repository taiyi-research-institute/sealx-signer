// HMAC auth verifier tests — pure module, no chrome/DOM dependency.
// Run: node --test test/auth-verify.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stableStringify, buildAuthBody, verifyAuthSignature } from '../src/entries/background/utils/auth.js';

const FIXED_NOW = 1_700_000_000_000;

test('stableStringify is order-independent', () => {
  assert.equal(stableStringify({ b: 1, a: { d: 2, c: 3 } }), stableStringify({ a: { c: 3, d: 2 }, b: 1 }));
});

test('stableStringify keeps arrays and undefined-wrapped objects consistent', () => {
  assert.equal(stableStringify({ t: 'sign', p: [1, 2] }), stableStringify({ p: [1, 2], t: 'sign' }));
});

test('buildAuthBody covers topic/payload/requestId/issuedAt', () => {
  const body = buildAuthBody({ topic: 'sign', payload: { x: 1 }, requestId: 'QN-1-2', issuedAt: FIXED_NOW });
  assert.deepEqual(body, { topic: 'sign', payload: { x: 1 }, requestId: 'QN-1-2', issuedAt: FIXED_NOW });
});

test('verifyAuthSignature rejects missing/invalid fields', async () => {
  const secret = 'ab'.repeat(32);
  const good = buildAuthBody({ topic: 'sign', payload: { x: 1 }, requestId: 'QN-1-2', issuedAt: FIXED_NOW });
  // no sig
  assert.equal(await verifyAuthSignature({ secret, body: good, auth: {}, now: FIXED_NOW, seen: new Set() }), 'AUTH_INVALID');
  // stale timestamp
  assert.equal(await verifyAuthSignature({ secret, body: good, auth: { sig: 'x'.repeat(64), issuedAt: FIXED_NOW, requestId: 'QN-1-2' }, now: FIXED_NOW + 61_000, seen: new Set() }), 'AUTH_INVALID');
  // replay
  const sig = await import('../src/entries/background/utils/auth.js').then(m => m.computeSignature(secret, good));
  const seen = new Set(['QN-1-2']);
  assert.equal(await verifyAuthSignature({ secret, body: good, auth: { sig, issuedAt: FIXED_NOW, requestId: 'QN-1-2' }, now: FIXED_NOW, seen }), 'AUTH_INVALID');
});

test('verifyAuthSignature accepts a fresh, unique, correctly-signed body', async () => {
  const secret = 'cd'.repeat(32);
  const body = buildAuthBody({ topic: 'sign', payload: { x: 1 }, requestId: 'QN-9-9', issuedAt: FIXED_NOW });
  const sig = await (await import('../src/entries/background/utils/auth.js')).computeSignature(secret, body);
  assert.equal(await verifyAuthSignature({ secret, body, auth: { sig, issuedAt: FIXED_NOW, requestId: 'QN-9-9' }, now: FIXED_NOW, seen: new Set() }), null);
});

test('verifyAuthSignature rejects a tampered payload', async () => {
  const secret = 'ef'.repeat(32);
  const body = buildAuthBody({ topic: 'sign', payload: { x: 1 }, requestId: 'QN-3-3', issuedAt: FIXED_NOW });
  const sig = await (await import('../src/entries/background/utils/auth.js')).computeSignature(secret, body);
  const tampered = { ...body, payload: { x: 2 } };
  assert.equal(await verifyAuthSignature({ secret, body: tampered, auth: { sig, issuedAt: FIXED_NOW, requestId: 'QN-3-3' }, now: FIXED_NOW, seen: new Set() }), 'AUTH_INVALID');
});
