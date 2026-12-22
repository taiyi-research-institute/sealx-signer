// Regression guard: PinError must ALWAYS carry a non-empty message.
//
// Why: `replyError` serializes an error to a string for the wire, and the client's
// `send()` used to treat a falsy `error` field as success. A bare `new PinError()`
// (empty message) therefore surfaced a wrong PIN as a successful login — the caller
// resolved with the echoed request payload. The messager fix detects failure by the
// PRESENCE of the `error` field; this test guards the other half — never emit an
// empty error string in the first place.
//
// Run: node --test test/pin-error-message.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PinError } from 'sealx-core';

test('PinError carries a non-empty message (default and explicit)', () => {
  assert.notEqual(new PinError().message, '', 'default message must not be empty');
  assert.notEqual(new PinError('').message, '', 'explicit empty falls back, never empty');
  assert.equal(new PinError('Incorrect PIN').message, 'Incorrect PIN', 'explicit message is kept');
});
