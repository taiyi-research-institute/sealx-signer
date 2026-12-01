// KDF versioning & legacy-PIN migration tests.
//
// Runs with the Node built-in test runner — no extra dependencies:
//   node --test test/kdf-migration.test.mjs
//
// Uses the REAL sealx-core build (the library that produced existing users'
// records) to create a legacy v1 record, then exercises the new v2 path and the
// unlock-time migration, asserting the SAME PIN keeps working before and after.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));
// Load the CJS build (root pnpm install provides this dependency).
const core = require('sealx-core');

// PBKDF2 iterations MUST match extension/src/entries/background/utils/crypto.ts.
const V2_ITERATIONS = 600_000;
const LEGACY_SEALX_KEY = '7f35d4e45d3724baa39beb35202c6955a55e24fff815335c4c72b86d3b8ffa7c';

const enc = new TextEncoder(), dec = new TextDecoder();
const toB64 = (b) => btoa(String.fromCharCode(...b));
const fromB64 = (s) => new Uint8Array(atob(s).split('').map((c) => c.charCodeAt(0)));
const randHex = () => Array.from(crypto.getRandomValues(new Uint8Array(16))).map((b) => b.toString(16).padStart(2, '0')).join('');
async function sha256hex(s) {
    const d = await crypto.subtle.digest('SHA-256', enc.encode(s));
    return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function deriveAesKey(secret, salt, iterations) {
    const m = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'PBKDF2' }, false, ['deriveKey']);
    return crypto.subtle.deriveKey(
        { name: 'PBKDF2', salt: enc.encode(salt), iterations, hash: 'SHA-256' },
        m, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
    );
}
async function v2enc(plaintext, secret, salt) {
    const k = await deriveAesKey(secret, salt, V2_ITERATIONS);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, enc.encode(plaintext));
    return { iv: toB64(iv), encrypted: toB64(new Uint8Array(ct)) };
}
async function v2dec(secret, ct, iv, salt) {
    const k = await deriveAesKey(secret, salt, V2_ITERATIONS);
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv) }, k, fromB64(ct));
    return dec.decode(pt);
}

// Mirror of extension .../crypto.ts encodePrivateKey, parameterised by version.
async function encode(address, privateKey, M, version) {
    const nonce = Date.now().toString(), salt = randHex();
    const s1 = await sha256hex(`${M},${salt},${nonce}`), s2 = await sha256hex(`${M},${nonce},${salt}`);
    const inner = version === 2 ? await v2enc(privateKey, s1, s2) : await core.encryptPrivateKey(privateKey, s1, s2);
    const record = { privateKey: inner.encrypted, iv: inner.iv, nonce, salt };
    const salt1 = randHex();
    const outerSalt = await sha256hex(M + salt1 + address);
    const outer = version === 2 ? await v2enc(JSON.stringify(record), M, outerSalt) : await core.encryptPrivateKey(JSON.stringify(record), M, outerSalt);
    return { id: await sha256hex(M), address, encrypted: outer.encrypted, iv: outer.iv, slat: salt1, kdfVersion: version === 2 ? 2 : undefined };
}

// Mirror of decodeEncryptedPrivateKey — dispatches on kdfVersion.
async function decode(record, M, address) {
    const v2 = (record.kdfVersion ?? 1) >= 2;
    const dk = await sha256hex(M + record.slat + address);
    const outerPt = v2 ? await v2dec(M, record.encrypted, record.iv, dk) : await core.decryptPrivateKey(M, record.encrypted, record.iv, dk);
    const kd = JSON.parse(outerPt);
    const s1 = await sha256hex(`${M},${kd.salt},${kd.nonce}`), s2 = await sha256hex(`${M},${kd.nonce},${kd.salt}`);
    return v2 ? await v2dec(s1, kd.privateKey, kd.iv, s2) : await core.decryptPrivateKey(s1, kd.privateKey, kd.iv, s2);
}

const hashPin = (rawPin) => sha256hex(rawPin + LEGACY_SEALX_KEY);
const ADDRESS = '0x9a0000000000000000000000000000000000009a';
const PK = '0x' + 'f'.repeat(64);

test('legacy v1 record (real sealx-core) unlocks with the SAME PIN on v2 code', async () => {
    const M = await hashPin('739201');
    const legacy = await encode(ADDRESS, PK, M, 1);
    assert.equal(legacy.kdfVersion, undefined, 'legacy record has no kdfVersion');
    assert.equal(await decode(legacy, M, ADDRESS), PK, 'same PIN decrypts the old record');
});

test('migration v1→v2 keeps id and same-PIN unlock, to the SAME key', async () => {
    const M = await hashPin('739201');
    const legacy = await encode(ADDRESS, PK, M, 1);
    const before = await decode(legacy, M, ADDRESS);
    const upgraded = await encode(ADDRESS, before, M, 2);
    assert.equal(upgraded.kdfVersion, 2);
    assert.equal(upgraded.id, legacy.id, 'record id unchanged (same PIN still finds it)');
    assert.equal(await decode(upgraded, M, ADDRESS), PK, 'upgraded record unlocks with same PIN');
});

test('wrong PIN is rejected before and after migration', async () => {
    const M = await hashPin('739201');
    const wrong = await hashPin('000000');
    const legacy = await encode(ADDRESS, PK, M, 1);
    const upgraded = await encode(ADDRESS, PK, M, 2);
    await assert.rejects(() => decode(legacy, wrong, ADDRESS), 'legacy: wrong PIN rejected');
    await assert.rejects(() => decode(upgraded, wrong, ADDRESS), 'v2: wrong PIN rejected');
});

test('PIN reset: new PIN unlocks, old PIN no longer does', async () => {
    const oldM = await hashPin('739201');
    const newM = await hashPin('888888');
    const reset = await encode(ADDRESS, PK, newM, 2);
    assert.equal(await decode(reset, newM, ADDRESS), PK, 'new PIN unlocks after reset');
    await assert.rejects(() => decode(reset, oldM, ADDRESS), 'old PIN rejected after reset');
});

// ---------------------------------------------------------------------------
// Step B — pepper rotation. Mirrors migratePrivateKey(): a record written under
// the OLD pepper is located by the old material, decrypted, re-written under the
// NEW pepper (which changes the storage id), then the old copy is removed.
// ---------------------------------------------------------------------------
const NEW_SEALX_KEY = 'c0ffee' + '0123456789abcdef'.repeat(3) + 'feed'; // a rotated pepper
const hashMaterial = (rawPin, pepper) => sha256hex(rawPin + pepper);

// Mirror of migratePrivateKey: locate by new id → else old id; rewrite; keep-safe.
async function migrate(store, rawPin, oldPepper, newPepper) {
    const newM = await hashMaterial(rawPin, newPepper);
    const oldM = await hashMaterial(rawPin, oldPepper);
    const newId = await sha256hex(newM);
    const oldId = await sha256hex(oldM);
    if (store[newId]) return { record: store[newId], id: newId, migrated: false };
    if (newId === oldId || !store[oldId]) return { record: null, id: null, migrated: false };
    const legacy = store[oldId];
    const pk = await decode(legacy, oldM, legacy.address); // decrypt with OLD material
    const upgraded = await encode(legacy.address, pk, newM, 2); // re-write under NEW material
    assert.equal(upgraded.id, newId, 're-encrypted record lands on the new id');
    const verify = await decode(upgraded, newM, upgraded.address); // prove before delete
    assert.equal(verify, pk, 'new record round-trips before old is removed');
    store[newId] = upgraded;
    delete store[oldId];
    return { record: upgraded, id: newId, migrated: true };
}

test('Step B: old-pepper record migrates to new pepper; SAME PIN still unlocks', async () => {
    const rawPin = '739201';
    const oldM = await hashMaterial(rawPin, LEGACY_SEALX_KEY);
    const newM = await hashMaterial(rawPin, NEW_SEALX_KEY);

    // A legacy record created (by old extension) under the OLD pepper.
    const legacy = await encode(ADDRESS, PK, oldM, 1);
    const store = { [legacy.id]: legacy };

    // The old material still unlocks it BEFORE migration (pin is not lost).
    assert.equal(await decode(store[legacy.id], oldM, ADDRESS), PK, 'old pepper unlocks legacy record');

    const res = await migrate(store, rawPin, LEGACY_SEALX_KEY, NEW_SEALX_KEY);
    assert.equal(res.migrated, true, 'record was migrated');
    assert.notEqual(res.id, legacy.id, 'storage id changed with the pepper');
    assert.equal(store[legacy.id], undefined, 'legacy record removed');
    assert.equal(await decode(res.record, newM, ADDRESS), PK, 'SAME pin unlocks via new pepper');
});

test('Step B: migration is idempotent and wrong PIN still rejected', async () => {
    const rawPin = '739201';
    const oldM = await hashMaterial(rawPin, LEGACY_SEALX_KEY);
    const newM = await hashMaterial(rawPin, NEW_SEALX_KEY);
    const legacy = await encode(ADDRESS, PK, oldM, 2);
    const store = { [legacy.id]: legacy };

    const first = await migrate(store, rawPin, LEGACY_SEALX_KEY, NEW_SEALX_KEY);
    assert.equal(first.migrated, true);
    const second = await migrate(store, rawPin, LEGACY_SEALX_KEY, NEW_SEALX_KEY);
    assert.equal(second.migrated, false, 'second run is a no-op (already on new pepper)');
    assert.equal(second.record.id, first.record.id, 'same record, not duplicated');

    // Wrong pin (different material) finds no record and decrypt fails if forced.
    const wrongM = await hashMaterial('000000', NEW_SEALX_KEY);
    await assert.rejects(() => decode(first.record, wrongM, ADDRESS), 'wrong PIN rejected after rotation');
});

