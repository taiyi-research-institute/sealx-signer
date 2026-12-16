import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    clampSessionTimeout,
    normalizeSessionTimeout,
    hostFromTransport,
    normalizeUserId,
    normalizeSiteTitle,
    MAX_SESSION_TIMEOUT_MINUTES,
    MIN_SESSION_TIMEOUT_MINUTES,
    MAX_TITLE_LENGTH,
} from '../src/entries/background/utils/request-policy.js';

const NUL = String.fromCharCode(0);
const UNIT_CHAR = String.fromCharCode(31);

// ---- normalizeSessionTimeout: regression for "any web page could disable auto-lock" ----
// The value feeds `expire = Date.now() + sessionTimeout * 60_000` and is persisted, so an
// unvalidated payload was a permanent, silent loss of the wallet's auto-lock.

test('accepts every value the panel UI can produce', () => {
  for (const minutes of [1, 2, 5, 10, 15, 30]) {
    assert.deepEqual(normalizeSessionTimeout(minutes), { ok: true, minutes });
  }
});

test('accepts the boundary values', () => {
  assert.equal(normalizeSessionTimeout(MIN_SESSION_TIMEOUT_MINUTES).ok, true);
  assert.equal(normalizeSessionTimeout(MAX_SESSION_TIMEOUT_MINUTES).ok, true);
});

test('rejects the attack payload that disables auto-lock', () => {
  assert.equal(normalizeSessionTimeout(1e12).ok, false);
  assert.equal(normalizeSessionTimeout(Number.MAX_SAFE_INTEGER).ok, false);
  assert.equal(normalizeSessionTimeout(MAX_SESSION_TIMEOUT_MINUTES + 1).ok, false);
});

test('rejects zero, negative and fractional minutes', () => {
  assert.equal(normalizeSessionTimeout(0).ok, false);
  assert.equal(normalizeSessionTimeout(-5).ok, false);
  assert.equal(normalizeSessionTimeout(0.5).ok, false);
  assert.equal(normalizeSessionTimeout(1.5).ok, false);
});

test('rejects non-finite numbers', () => {
  assert.equal(normalizeSessionTimeout(Infinity).ok, false);
  assert.equal(normalizeSessionTimeout(-Infinity).ok, false);
  assert.equal(normalizeSessionTimeout(NaN).ok, false);
});

test('rejects non-numbers instead of coercing them', () => {
  // '1e400' would pass a naive Number(value) check; strings are not what the panel sends.
  assert.equal(normalizeSessionTimeout('5').ok, false);
  assert.equal(normalizeSessionTimeout('').ok, false);
  assert.equal(normalizeSessionTimeout(null).ok, false);
  assert.equal(normalizeSessionTimeout(undefined).ok, false);
  assert.equal(normalizeSessionTimeout(true).ok, false);
  assert.equal(normalizeSessionTimeout([5]).ok, false);
  assert.equal(normalizeSessionTimeout({ minutes: 5 }).ok, false);
});

test('reports a distinct reason so the handler error stays actionable', () => {
  assert.match(normalizeSessionTimeout(1e12).reason, /above maximum/);
  assert.match(normalizeSessionTimeout(-1).reason, /below minimum/);
  assert.match(normalizeSessionTimeout('5').reason, /must be a number/);
});

// ---- clampSessionTimeout: read-side healing for pre-fix stored values ----

test('passes through valid stored values', () => {
  assert.equal(clampSessionTimeout(30, 5), 30);
  assert.equal(clampSessionTimeout(1, 5), 1);
});

test('heals a poisoned legacy value back to the caller default, not to the ceiling', () => {
  // 1e12 could only have come from the old unvalidated page-reachable write; clamping to 1440
  // would preserve the attacker's intent (auto-lock effectively off).
  assert.equal(clampSessionTimeout(1e12, 5), 5);
  assert.equal(clampSessionTimeout(999999, 3), 3);
});

test('heals missing/garbage values while keeping each call site default', () => {
  assert.equal(clampSessionTimeout(undefined, 3), 3);
  assert.equal(clampSessionTimeout(null, 5), 5);
  assert.equal(clampSessionTimeout(NaN, 5), 5);
  assert.equal(clampSessionTimeout('5', 5), 5);
  assert.equal(clampSessionTimeout(0, 5), 5);
  assert.equal(clampSessionTimeout(-3, 5), 5);
});

test('an unusable fallback never escapes the valid range', () => {
  assert.equal(clampSessionTimeout(1e12, 1e12), MIN_SESSION_TIMEOUT_MINUTES);
  assert.equal(clampSessionTimeout(1e12, 0), MIN_SESSION_TIMEOUT_MINUTES);
});

// ---- hostFromTransport: the trustworthy site identity behind the CONNECT fix ----

test('derives the host from an https origin', () => {
  assert.equal(hostFromTransport('https://app.example.com'), 'app.example.com');
  assert.equal(hostFromTransport('https://example.com'), 'example.com');
});

test('keeps a non-default port, matching window.location.host', () => {
  assert.equal(hostFromTransport('http://127.0.0.1:3000'), '127.0.0.1:3000');
  assert.equal(hostFromTransport('http://localhost:5173'), 'localhost:5173');
});

test('accepts a full URL (sender.url fallback) and ignores path/query', () => {
  assert.equal(hostFromTransport('https://evil.example/steal?next=1'), 'evil.example');
  assert.equal(hostFromTransport('https://evil.example#fragment'), 'evil.example');
});

test('returns no host for extension, opaque or malformed transports', () => {
  assert.equal(hostFromTransport('chrome-extension://gifkocmfmnhpjhhmhnimbbojkledfppc'), '');
  assert.equal(hostFromTransport('null'), ''); // sandboxed frame: opaque origin
  assert.equal(hostFromTransport('file:///tmp/x.html'), '');
  assert.equal(hostFromTransport('data:text/html,hi'), '');
  assert.equal(hostFromTransport('not a url'), '');
  assert.equal(hostFromTransport(''), '');
  assert.equal(hostFromTransport(undefined), '');
  assert.equal(hostFromTransport(null), '');
  assert.equal(hostFromTransport(42), '');
});

test('does not be fooled by an embedded credentials or authority lookalike', () => {
  // A page cannot reach these through sender.origin/url, but the parser must not leak a host
  // that looks like a victim domain either.
  assert.equal(hostFromTransport('https://evil.example/?next=https://bank.example'), 'evil.example');
  assert.equal(hostFromTransport('https://bank.example.evil.example'), 'bank.example.evil.example');
});

// ---- normalizeUserId / normalizeSiteTitle: bounded attacker input ----

test('normalizes string and numeric user ids', () => {
  assert.deepEqual(normalizeUserId('u1'), { ok: true, userId: 'u1' });
  assert.deepEqual(normalizeUserId(42), { ok: true, userId: '42' });
  assert.deepEqual(normalizeUserId('  u1  '), { ok: true, userId: 'u1' });
});

test('rejects empty, wrong-typed, oversized and control-bearing user ids', () => {
  assert.equal(normalizeUserId('').ok, false);
  assert.equal(normalizeUserId('   ').ok, false);
  assert.equal(normalizeUserId(null).ok, false);
  assert.equal(normalizeUserId(undefined).ok, false);
  assert.equal(normalizeUserId({}).ok, false);
  assert.equal(normalizeUserId('x'.repeat(257)).ok, false);
  assert.equal(normalizeUserId('a' + UNIT_CHAR + 'b').ok, false);
  assert.equal(normalizeUserId('a' + NUL + 'b').ok, false);
});

test('bounds the page-supplied title and strips control characters', () => {
  assert.equal(normalizeSiteTitle('Example'), 'Example');
  assert.equal(normalizeSiteTitle('a' + NUL + 'b'), 'ab');
  assert.equal(normalizeSiteTitle('a\tb'), 'ab');
  assert.equal(normalizeSiteTitle('x'.repeat(5000)).length, MAX_TITLE_LENGTH);
  assert.equal(normalizeSiteTitle(undefined), '');
  assert.equal(normalizeSiteTitle(null), '');
  assert.equal(normalizeSiteTitle(42), '');
});
