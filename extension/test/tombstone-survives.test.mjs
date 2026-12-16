import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Guards the tombstone / targeted-delete contract introduced in P1-6. The pepper upgrade must
// retire (not destroy) the legacy row so an older build can roll back, and must never wipe the
// whole sealx-pk store behind that tombstone's back.

const STATE = readFileSync(
    new URL('../src/entries/background/state/index.ts', import.meta.url),
    'utf8',
);

test('migratePrivateKey tombstones the legacy row instead of deleting it', () => {
    const start = STATE.indexOf('export const migratePrivateKey');
    const body = STATE.slice(start, STATE.indexOf('\n}', start));
    assert.match(body, /retired:\s*true/);
    assert.match(body, /retiredAt:\s*Date\.now\(\)/);
    // The legacy row must be rewritten in place, never removeItem(d).
    assert.doesNotMatch(body, /wdb\.removeItem\(legacyId\)/);
});

test('the record resolver ignores retired rows', () => {
    // The policy moved into the pure, unit-tested module (utils/record-candidates.js); the state
    // layer only adapts it to IndexedDB. Assert both halves: the rule exists, and nothing bypasses it.
    const CANDIDATES = readFileSync(
        new URL('../src/entries/background/utils/record-candidates.js', import.meta.url),
        'utf8',
    );
    assert.match(CANDIDATES, /if \(!record \|\| record\.retired\) continue/);
    const start = STATE.indexOf('const resolvePrivateKeyRecord');
    const body = STATE.slice(start, STATE.indexOf('\n}', start));
    assert.match(body, /resolvePkRecord/);
    // No hand-rolled second copy of the lookup: a direct getItem here would skip the retired filter.
    assert.doesNotMatch(body, /db\.getItem<PrivateKeyStoreRecord>\((?!id\))/);
    assert.doesNotMatch(body, /recordIdFromMaterial/);
});

test('the KDF migration aborts if the row was tombstoned concurrently', () => {
    const start = STATE.indexOf('const migratePrivateKeyRecord');
    const body = STATE.slice(start, STATE.indexOf('\n}', start));
    // Re-reads under the lock and returns without writing if retired/missing.
    assert.match(body, /db\.getItem<PrivateKeyStoreRecord>\(record\.id\)/);
    assert.match(body, /!current \|\| current\.retired/);
    assert.doesNotMatch(body, /await db\.clear\(\)/);
});

test('sealx-pk is only ever wholesale-clear()d in initializeSealx (import/new-wallet)', () => {
    // Count real `db.clear()` call sites (not the words inside comments) and confirm the single
    // one lives in initializeSealx — import replaces the wallet, so wiping is correct there.
    const callSites = [...STATE.matchAll(/await\s+(?:w?db)\.clear\(\)/g)];
    assert.equal(callSites.length, 1, 'exactly one db.clear() call remains');
    const idx = callSites[0].index;
    const initializeStart = STATE.indexOf('export const initializeSealx');
    const initializeEnd = STATE.indexOf('\n}\n', initializeStart);
    assert.ok(idx > initializeStart && idx < initializeEnd, 'the only clear() is inside initializeSealx');
});

test('resetSealxPin deletes only the old ids, not the whole store', () => {
    const start = STATE.indexOf('export const resetSealxPin');
    const body = STATE.slice(start, STATE.indexOf('\n}', start));
    assert.match(body, /db\.removeItem\(oldId\)/);
    assert.doesNotMatch(body, /await\s+(?:w?db)\.clear\(\)/);
});
