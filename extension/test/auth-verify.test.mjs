// HMAC auth verifier tests — pure module, no chrome/DOM dependency.
// Run: node --test test/auth-verify.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  stableStringify,
  buildAuthBody,
  computeSignature,
  verifyAuthSignature,
} from '../src/entries/background/utils/auth.js';

const FIXED_NOW = 1_700_000_000_000;

test('stableStringify is order-independent', () => {
  assert.equal(stableStringify({ b: 1, a: { d: 2, c: 3 } }), stableStringify({ a: { c: 3, d: 2 }, b: 1 }));
});

test('stableStringify handles nested arrays and drops undefined object fields', () => {
  // (a) nested arrays canonicalize regardless of key order
  assert.equal(
    stableStringify({ t: 'sign', p: [[1, 2], [3]] }),
    stableStringify({ p: [[1, 2], [3]], t: 'sign' }),
  );
  // (b) an undefined object field is dropped, matching JSON transport
  assert.equal(stableStringify({ a: undefined, b: 1 }), stableStringify({ b: 1 }));
});

test('buildAuthBody covers topic/payload/requestId/issuedAt', () => {
  const body = buildAuthBody({ topic: 'sign', payload: { x: 1 }, requestId: 'QN-1-2', issuedAt: FIXED_NOW });
  assert.deepEqual(body, { topic: 'sign', payload: { x: 1 }, requestId: 'QN-1-2', issuedAt: FIXED_NOW });
});

test('verifyAuthSignature rejects missing/invalid fields', async () => {
  const secret = 'ab'.repeat(32);
  const good = buildAuthBody({ topic: 'sign', payload: { x: 1 }, requestId: 'QN-1-2', issuedAt: FIXED_NOW });
  const sig = await computeSignature(secret, good);
  // no sig
  assert.equal(await verifyAuthSignature({ secret, body: good, auth: {}, now: FIXED_NOW, seen: new Set() }), 'AUTH_INVALID');
  // malformed sig format (64 non-hex chars) rejected before any HMAC work
  assert.equal(await verifyAuthSignature({ secret, body: good, auth: { sig: 'g'.repeat(64), issuedAt: FIXED_NOW, requestId: 'QN-1-2' }, now: FIXED_NOW, seen: new Set() }), 'AUTH_INVALID');
  // stale timestamp (valid sig, so the skew window — not the format check — rejects it)
  assert.equal(await verifyAuthSignature({ secret, body: good, auth: { sig, issuedAt: FIXED_NOW, requestId: 'QN-1-2' }, now: FIXED_NOW + 61_000, seen: new Set() }), 'AUTH_INVALID');
  // replay
  const seen = new Set(['QN-1-2']);
  assert.equal(await verifyAuthSignature({ secret, body: good, auth: { sig, issuedAt: FIXED_NOW, requestId: 'QN-1-2' }, now: FIXED_NOW, seen }), 'AUTH_INVALID');
});

test('verifyAuthSignature accepts a fresh, unique, correctly-signed body', async () => {
  const secret = 'cd'.repeat(32);
  const body = buildAuthBody({ topic: 'sign', payload: { x: 1 }, requestId: 'QN-9-9', issuedAt: FIXED_NOW });
  const sig = await computeSignature(secret, body);
  assert.equal(await verifyAuthSignature({ secret, body, auth: { sig, issuedAt: FIXED_NOW, requestId: 'QN-9-9' }, now: FIXED_NOW, seen: new Set() }), null);
});

test('verifyAuthSignature rejects a tampered payload', async () => {
  const secret = 'ef'.repeat(32);
  const body = buildAuthBody({ topic: 'sign', payload: { x: 1 }, requestId: 'QN-3-3', issuedAt: FIXED_NOW });
  const sig = await computeSignature(secret, body);
  const tampered = { ...body, payload: { x: 2 } };
  assert.equal(await verifyAuthSignature({ secret, body: tampered, auth: { sig, issuedAt: FIXED_NOW, requestId: 'QN-3-3' }, now: FIXED_NOW, seen: new Set() }), 'AUTH_INVALID');
});

test('undefined fields sign to the same value as the JSON round-tripped body', async () => {
  const secret = 'aa'.repeat(32);
  // Pre-transport body carries explicit undefined fields (top-level and nested).
  const original = { topic: 'sign', payload: { x: 1, drop: undefined }, requestId: 'QN-5-5', issuedAt: FIXED_NOW, note: undefined };
  const roundTripped = JSON.parse(JSON.stringify(original));
  const sig = await computeSignature(secret, original);
  assert.equal(sig, await computeSignature(secret, roundTripped), 'same signature before/after transport');
  assert.equal(
    await verifyAuthSignature({ secret, body: roundTripped, auth: { sig, issuedAt: FIXED_NOW, requestId: 'QN-5-5' }, now: FIXED_NOW, seen: new Set() }),
    null,
    'verifies a signature computed on the pre-transport body',
  );
});

test('skew boundary: exactly 60s accepted, beyond rejected (past and future)', async () => {
  const secret = 'bb'.repeat(32);
  const body = buildAuthBody({ topic: 'sign', payload: { x: 1 }, requestId: 'QN-6-6', issuedAt: FIXED_NOW });
  const sig = await computeSignature(secret, body);
  const auth = { sig, issuedAt: FIXED_NOW, requestId: 'QN-6-6' };
  assert.equal(await verifyAuthSignature({ secret, body, auth, now: FIXED_NOW + 60_000, seen: new Set() }), null, 'exactly 60s accepted');
  assert.equal(await verifyAuthSignature({ secret, body, auth, now: FIXED_NOW + 60_001, seen: new Set() }), 'AUTH_INVALID', '>60s in the past rejected');
  assert.equal(await verifyAuthSignature({ secret, body, auth, now: FIXED_NOW - 60_001, seen: new Set() }), 'AUTH_INVALID', '>60s in the future rejected');
});

test('invalid secrets fail closed (no throw)', async () => {
  const secret = 'cc'.repeat(32);
  const body = buildAuthBody({ topic: 'sign', payload: { x: 1 }, requestId: 'QN-7-7', issuedAt: FIXED_NOW });
  for (const bad of ['', 'abc', 'zz'.repeat(32), secret.slice(0, -1)]) {
    assert.equal(await computeSignature(bad, body), null, `computeSignature(${JSON.stringify(bad)}) -> null`);
    assert.equal(
      await verifyAuthSignature({ secret: bad, body, auth: { sig: 'a'.repeat(64), issuedAt: FIXED_NOW, requestId: 'QN-7-7' }, now: FIXED_NOW, seen: new Set() }),
      'AUTH_INVALID',
      `verifyAuthSignature with bad secret rejected`,
    );
  }
});

test('non-finite now is rejected', async () => {
  const secret = 'dd'.repeat(32);
  const body = buildAuthBody({ topic: 'sign', payload: { x: 1 }, requestId: 'QN-8-8', issuedAt: FIXED_NOW });
  const sig = await computeSignature(secret, body);
  const auth = { sig, issuedAt: FIXED_NOW, requestId: 'QN-8-8' };
  assert.equal(await verifyAuthSignature({ secret, body, auth, now: NaN, seen: new Set() }), 'AUTH_INVALID');
  assert.equal(await verifyAuthSignature({ secret, body, auth, now: undefined, seen: new Set() }), 'AUTH_INVALID');
});

test('successful verify consumes the requestId into seen', async () => {
  const secret = 'ee'.repeat(32);
  const body = buildAuthBody({ topic: 'sign', payload: { x: 1 }, requestId: 'QN-0-0', issuedAt: FIXED_NOW });
  const sig = await computeSignature(secret, body);
  const seen = new Set();
  const auth = { sig, issuedAt: FIXED_NOW, requestId: 'QN-0-0' };
  assert.equal(await verifyAuthSignature({ secret, body, auth, now: FIXED_NOW, seen }), null);
  assert.ok(seen.has('QN-0-0'), 'requestId recorded on success');
  // A replay of the same envelope is now refused.
  assert.equal(await verifyAuthSignature({ secret, body, auth, now: FIXED_NOW, seen }), 'AUTH_INVALID');
});
