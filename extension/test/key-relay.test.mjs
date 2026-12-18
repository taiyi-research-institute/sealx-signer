import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The fullscreen side-panel PIN keyboard relay travels through chrome.storage.onChanged.
// It MUST use the `local` area: the background pins chrome.storage.session to
// TRUSTED_CONTEXTS, at which level content scripts have no session access and receive no
// session onChanged events — a session-based signal silently never arrives.

const PANEL = readFileSync(
    new URL('../src/entries/popup/components/password/index.tsx', import.meta.url),
    'utf8',
);
const CONTENT = readFileSync(
    new URL('../src/entries/content/index.tsx', import.meta.url),
    'utf8',
);
const BACKGROUND = readFileSync(
    new URL('../src/entries/background/index.ts', import.meta.url),
    'utf8',
);

test('the panel arms/disarms the relay through storage.local', () => {
  assert.match(PANEL, /chrome\.storage\.local\s*\.set\(\{ sealxArmKeyRelay: Date\.now\(\) \}\)/);
  assert.match(PANEL, /chrome\.storage\.local\.set\(\{ sealxArmKeyRelay: 0 \}\)/);
  assert.doesNotMatch(PANEL, /chrome\.storage\.session\s*\.set\(\{ sealxArmKeyRelay/);
  assert.doesNotMatch(PANEL, /chrome\.storage\.session\.set\(\{ sealxArmKeyRelay: 0 \}\)/);
});

test('the content listener is scoped to the local area', () => {
  // Match the registration, not the exact inline arrow — the handler is now a named function so it can
  // be removed on context invalidation. The real invariant is the local-area guard asserted next.
  assert.match(CONTENT, /chrome\.storage\.onChanged\.addListener\(/);
  assert.match(CONTENT, /if \(areaName !== 'local'\) return;/);
});

test('the relay still self-expires, so a stale local flag cannot keep it armed', () => {
  // Arming happens only on a change event (never from a stored read), and every arm is bounded.
  assert.match(CONTENT, /const PIN_KEY_RELAY_TIMEOUT_MS = \d+/);
  assert.match(CONTENT, /setTimeout\(stopPinKeyRelay, PIN_KEY_RELAY_TIMEOUT_MS\)/);
  assert.doesNotMatch(CONTENT, /chrome\.storage\.local\.get\(\[[^\]]*sealxArmKeyRelay/);
});

test('the background keeps session storage pinned to trusted contexts', () => {
  // This is the constraint that forced the relay to `local` — and the reason the _auth secret is
  // invisible to content scripts (and therefore to any web page).
  assert.match(BACKGROUND, /setAccessLevel\?\.\(\{ accessLevel: 'TRUSTED_CONTEXTS' \}\)/);
  assert.doesNotMatch(BACKGROUND, /TRUSTED_AND_UNTRUSTED_CONTEXTS/);
});
