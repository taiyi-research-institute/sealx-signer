import { test } from 'node:test';
import assert from 'node:assert/strict';
import CryptoJS from 'crypto-js';
import {
  buildPkCandidates,
  pickLivePkRecord,
  resolvePkRecord,
  rowIsLegacy,
  liveRowsOnLegacyPepper,
} from '../src/entries/background/utils/record-candidates.js';
import {
  LEGACY_PEPPER,
  PEPPER_KIND_CURRENT,
  PEPPER_KIND_LEGACY,
} from '../src/entries/background/utils/install-pepper.js';

const sha = (s) => CryptoJS.SHA256(s).toString(CryptoJS.enc.Hex);
// Exactly what the panel sends: material = SHA256(pin + pepper), id = SHA256(material).
const installMaterial = (pin, pepper) => sha(pin + pepper);
const idOf = (material) => sha(material);
const INSTALL_PEPPER = 'c'.repeat(64);
const USER_PIN = '123456';

const cur = installMaterial(USER_PIN, INSTALL_PEPPER);
const leg = installMaterial(USER_PIN, LEGACY_PEPPER);

test('candidates are ordered current-then-legacy and carry their pepper kind', () => {
  const c = buildPkCandidates(cur, leg);
  assert.equal(c.length, 2);
  assert.equal(c[0].kind, PEPPER_KIND_CURRENT);
  assert.equal(c[0].id, idOf(cur));
  assert.equal(c[1].kind, PEPPER_KIND_LEGACY);
  assert.equal(c[1].id, idOf(leg));
});

test('unusable material never becomes a lookup', () => {
  // A blank current material yields a legacy-only list; the caller that must reject it is
  // resolvePkRecord (asserted below), which mirrors the old `if (!pin) throw` contract.
  const legacyOnly = buildPkCandidates('', leg);
  assert.equal(legacyOnly.length, 1);
  assert.equal(legacyOnly[0].kind, PEPPER_KIND_LEGACY);
  assert.deepEqual(buildPkCandidates(undefined, undefined), []);
  assert.deepEqual(buildPkCandidates(42, null), []);
  const only = buildPkCandidates(cur, '');
  assert.equal(only.length, 1);
  assert.equal(only[0].kind, PEPPER_KIND_CURRENT);
});

test('identical material collapses to a single candidate (no double read, no double count)', () => {
  const c = buildPkCandidates(cur, cur);
  assert.equal(c.length, 1);
});

test('resolution reports WHICH material matched, because that is what decrypts the row', async () => {
  const rows = new Map([[idOf(leg), { id: idOf(leg), address: '0xa', pepperKind: PEPPER_KIND_LEGACY }]]);
  const got = await resolvePkRecord(cur, leg, (id) => rows.get(id) ?? null);
  assert.ok(got);
  assert.equal(got.material, leg, 'a legacy row must be returned with the legacy material');
  assert.equal(got.kind, PEPPER_KIND_LEGACY);
});

test('current record wins when both ids exist', async () => {
  const rows = new Map([
    [idOf(cur), { id: idOf(cur), tag: 'current' }],
    [idOf(leg), { id: idOf(leg), tag: 'legacy' }],
  ]);
  const got = await resolvePkRecord(cur, leg, (id) => rows.get(id) ?? null);
  assert.equal(got.record.tag, 'current');
  assert.equal(got.kind, PEPPER_KIND_CURRENT);
});

test('retired rows never resolve — not the current one, not the legacy one', async () => {
  const retiredCurrent = await resolvePkRecord(cur, leg, (id) =>
    id === idOf(cur) ? { id, retired: true, retiredAt: 1 } : null);
  assert.equal(retiredCurrent, null);

  const retiredLegacy = await resolvePkRecord(cur, leg, (id) =>
    id === idOf(leg) ? { id, retired: true, retiredAt: 1 } : null);
  assert.equal(retiredLegacy, null, 'a superseded wallet must not be revivable by its old PIN');
});

test('a retired current row does not mask a live legacy row', async () => {
  const rows = new Map([
    [idOf(cur), { id: idOf(cur), retired: true }],
    [idOf(leg), { id: idOf(leg), pepperKind: PEPPER_KIND_LEGACY }],
  ]);
  const got = await resolvePkRecord(cur, leg, (id) => rows.get(id) ?? null);
  assert.equal(got.material, leg);
});

test('missing material throws instead of silently unlocking nothing', async () => {
  await assert.rejects(() => resolvePkRecord('', leg, () => null), /Invalid parameters/);
});

test('pickLivePkRecord tolerates an empty candidate list', async () => {
  let reads = 0;
  const got = await pickLivePkRecord([], () => { reads++; return { id: 'x' }; });
  assert.equal(got, null);
  assert.equal(reads, 0);
});

// ---- the detection regression this module guards ----

test('an unstamped row counts as legacy (that is what pre-rotation records look like)', () => {
  assert.equal(rowIsLegacy({ id: 'x' }), true);
  assert.equal(rowIsLegacy({ id: 'x', pepperKind: PEPPER_KIND_LEGACY }), true);
  assert.equal(rowIsLegacy({ id: 'x', pepperKind: PEPPER_KIND_CURRENT }), false);
  assert.equal(rowIsLegacy(null), false);
  assert.equal(rowIsLegacy('nope'), false);
});

test('a KDF-only bump of a legacy row must still report as needing the upgrade', () => {
  // What used to happen: encodePrivateKey hardcoded pepperKind:'install', so the transparent KDF
  // upgrade on unlock relabelled a legacy row as protected and cancelled its upgrade prompt forever.
  const legacyRowAfterKdfBump = { id: idOf(leg), kdfVersion: 2, pepperKind: PEPPER_KIND_LEGACY };
  assert.equal(liveRowsOnLegacyPepper([legacyRowAfterKdfBump]), true);

  const correctlyRelabelled = { id: idOf(cur), kdfVersion: 2, pepperKind: PEPPER_KIND_CURRENT };
  assert.equal(liveRowsOnLegacyPepper([correctlyRelabelled]), false);
});

test('tombstones do not hold the upgrade prompt open, but a legacy live row keeps it open', () => {
  const upgraded = [
    { id: idOf(cur), pepperKind: PEPPER_KIND_CURRENT },
    { id: idOf(leg), pepperKind: PEPPER_KIND_LEGACY, retired: true, retiredAt: 1 },
  ];
  assert.equal(liveRowsOnLegacyPepper(upgraded), false);

  const halfDone = [
    { id: idOf(leg), pepperKind: PEPPER_KIND_LEGACY },
    { id: idOf(cur), pepperKind: PEPPER_KIND_CURRENT, retired: true },
  ];
  assert.equal(liveRowsOnLegacyPepper(halfDone), true);
  assert.equal(liveRowsOnLegacyPepper([]), false);
  assert.equal(liveRowsOnLegacyPepper(null), false);
});
