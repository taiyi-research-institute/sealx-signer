import { test } from 'node:test';
import assert from 'node:assert/strict';
import CryptoJS from 'crypto-js';

import { encodeBackupV2, decodeBackupV2 } from '../src/entries/background/utils/backup-v2.js';
import { LEGACY_PEPPER } from '../src/entries/background/utils/install-pepper.js';

// The export path and the import path must key the v2 envelope with the SAME material. Export
// supplies `hashPinLegacy(recoveryPassword)` (the RAW 64-hex install-independent hash); import
// supplies `hashPinLegacy(tpPin)` as its first candidate. This test pins that contract end to end —
// it exists because the two halves once disagreed (export wrapped the key in `encodeSession`, import
// used the raw hash), which made EVERY freshly exported backup un-importable with "wrong password".
//
// It deliberately mirrors `hashPinLegacy` (`SHA256(pin + LEGACY_PEPPER)`) from the LEGACY_PEPPER
// constant so it fails if either side changes what it feeds the KDF.

const hashPinLegacy = (pin) => CryptoJS.SHA256(pin + LEGACY_PEPPER).toString(CryptoJS.enc.Hex);

const PRIVATE_KEY = '0x' + 'ab'.repeat(32);
const ADDRESS = '0x1111111111111111111111111111111111111111';
const RECOVERY_PASSWORD = 'correct horse battery staple';

test('a backup keyed with hashPinLegacy(pw) opens with hashPinLegacy(pw) — the real export/import contract', async () => {
    const material = hashPinLegacy(RECOVERY_PASSWORD);
    assert.match(material, /^[0-9a-f]{64}$/, 'the material must be the raw 64-hex hash');

    const file = await encodeBackupV2({ privateKey: PRIVATE_KEY, address: ADDRESS, passwordMaterial: material });
    const decoded = await decodeBackupV2(file, material);
    assert.equal(decoded.privateKey, PRIVATE_KEY);
    assert.equal(decoded.address, ADDRESS);
});

test('the key is really the supplied material — a different password does not open it', async () => {
    const file = await encodeBackupV2({
        privateKey: PRIVATE_KEY,
        address: ADDRESS,
        passwordMaterial: hashPinLegacy(RECOVERY_PASSWORD),
    });
    await assert.rejects(
        () => decodeBackupV2(file, hashPinLegacy(RECOVERY_PASSWORD + 'x')),
        (err) => err.code === 'wrong-password',
    );
});

test('a wrapped (encodeSession-shaped) material does NOT open a raw-keyed file — the bug this guards', async () => {
    // Reproduces the shipped defect's material shape: export once handed the KDF a hex(JSON{...})
    // blob instead of the raw hash. Importing such a file with the raw hash must fail, so the two
    // shapes can never silently pass for each other again.
    const wrapped = Buffer.from(JSON.stringify({ salt: 'x'.repeat(32), iv: 'y'.repeat(24), encrypted: 'z'.repeat(180) }), 'utf8').toString('hex');
    const file = await encodeBackupV2({ privateKey: PRIVATE_KEY, address: ADDRESS, passwordMaterial: wrapped });
    await assert.rejects(
        () => decodeBackupV2(file, hashPinLegacy(RECOVERY_PASSWORD)),
        (err) => err.code === 'wrong-password',
        'a file keyed with a wrapped blob must not open with the raw import material',
    );
    // …and it DOES open with the wrapped blob, confirming the format itself is fine.
    const ok = await decodeBackupV2(file, wrapped);
    assert.equal(ok.address, ADDRESS);
});
