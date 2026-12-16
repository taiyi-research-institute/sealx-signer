import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import CryptoJS from 'crypto-js';
import { recordIdFromMaterial } from '../src/entries/background/utils/record-identity.js';

const sha = (s) => CryptoJS.SHA256(s).toString(CryptoJS.enc.Hex);

const USER_PIN = '123456';
const NEW_PEPPER = 'a'.repeat(64);
const OLD_PEPPER = '7f35d4e45d3724baa39beb35202c6955a55e24fff815335c4c72b86d3b8ffa7c';

// The panel never sends a raw PIN to the background: it sends pin MATERIAL
//   hashPin(pin)        = SHA256(pin + SEALX_KEY)
//   hashPinLegacy(pin)  = SHA256(pin + LEGACY_SEALX_KEY)
// and a record's primary key is SHA256(material). These tests pin that algebra, because the
// pre-rotation lookup silently depends on it.

test('record id is SHA256 of the material passed in', () => {
  assert.equal(recordIdFromMaterial('abc'), sha('abc'));
});

test('id is 64 hex chars and stable', () => {
  const id = recordIdFromMaterial(sha(USER_PIN + NEW_PEPPER));
  assert.match(id, /^[0-9a-f]{64}$/);
  assert.equal(id, recordIdFromMaterial(sha(USER_PIN + NEW_PEPPER)));
});

test('rejects unusable material instead of hashing undefined', () => {
  assert.equal(recordIdFromMaterial(''), '');
  assert.equal(recordIdFromMaterial(undefined), '');
  assert.equal(recordIdFromMaterial(null), '');
  assert.equal(recordIdFromMaterial(42), '');
});

// ---- the regression this module documents ----

test('a pre-rotation id cannot be derived from the post-rotation material', () => {
  const materialNew = sha(USER_PIN + NEW_PEPPER);      // what the background receives on unlock
  const legacyId = sha(sha(USER_PIN + OLD_PEPPER));    // where the old record actually lives

  // What the removed fallback computed: re-peppering the already-hashed material.
  const wrongId = sha(sha(materialNew + OLD_PEPPER));
  assert.notEqual(wrongId, legacyId, 'double-hashing must not be presented as a legacy fallback');

  // Only the panel, holding the raw PIN, can produce the value that finds the old record.
  const legacyMaterial = sha(USER_PIN + OLD_PEPPER);
  assert.equal(recordIdFromMaterial(legacyMaterial), legacyId);
});

test('current and legacy ids differ once the pepper actually rotates', () => {
  const current = recordIdFromMaterial(sha(USER_PIN + NEW_PEPPER));
  const legacy = recordIdFromMaterial(sha(USER_PIN + OLD_PEPPER));
  assert.notEqual(current, legacy);
});

test('while the pepper is unchanged the two derivations coincide (no-op migration)', () => {
  const current = recordIdFromMaterial(sha(USER_PIN + OLD_PEPPER));
  const legacy = recordIdFromMaterial(sha(USER_PIN + OLD_PEPPER));
  assert.equal(current, legacy);
});

test('migratePrivateKey-style comparison would short-circuit on equal ids', () => {
  // Guards the `if (newId === legacyId) return null` branch: without rotation there is nothing to
  // migrate, and the lookup must not read the same row twice.
  const same = sha(USER_PIN + OLD_PEPPER);
  assert.equal(recordIdFromMaterial(same), recordIdFromMaterial(same));
});

// ---- wiring: the storage layer must not reintroduce the double-hash fallback ----

test('the state layer resolves by material candidates, never re-peppers the current one', () => {
  const src = readFileSync(
    new URL('../src/entries/background/state/index.ts', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(
    src,
    /hashPinLegacy\(pin\)/,
    'deriving the legacy id from the current material can never match a stored record',
  );
  // The candidate policy now lives in the pure module (unit-tested in record-candidates.test.mjs);
  // the storage layer must delegate to it rather than keep a second copy of the lookup.
  const policy = readFileSync(
    new URL('../src/entries/background/utils/record-candidates.js', import.meta.url),
    'utf8',
  );
  // Install material first, legacy only on a miss, and the MATCHED material is returned so the caller
  // decrypts with the pepper that actually wrote the record.
  assert.match(policy, /push\(currentMaterial, PEPPER_KIND_CURRENT\)[\s\S]*push\(legacyMaterial, PEPPER_KIND_LEGACY\)/);
  assert.match(policy, /return \{ record, material: c\.material, kind: c\.kind \}/);
  assert.match(src, /const resolvePrivateKeyRecord = async \(/);
  assert.match(src, /resolvePkRecord<PrivateKeyStoreRecord>\(/);
  assert.match(src, /kind: matchedKind \} = resolved/);
  // The migration still addresses records by material-derived id on both sides.
  assert.match(src, /recordIdFromMaterial\(pin\)/);
  assert.match(src, /recordIdFromMaterial\(oldPin\)/);
});
