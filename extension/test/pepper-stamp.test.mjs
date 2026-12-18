import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Invariants that keep the per-install pepper rotation honest. Each one failed silently before this
// batch: a hardcoded stamp made legacy wallets look already-protected (so the upgrade prompt never
// appeared), a pre-terminal migration call billed one typo twice, and a pepper-bound bundle key made
// the backup we *tell people to refresh* un-openable after a reinstall.

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const CRYPTO = read('../src/entries/background/utils/crypto.ts');
const STATE = read('../src/entries/background/state/index.ts');
const BG = read('../src/entries/background/index.ts');
const CLIENT = read('../src/core/background/index.ts');
const EXPORT = read('../src/entries/popup/components/key-manage/export.tsx');
const IMPORT = read('../src/entries/popup/components/key-manage/import.tsx');
const RESET = read('../src/entries/popup/components/reset-pin/index.tsx');
const UPGRADE = read('../src/entries/popup/components/security-upgrade/index.tsx');

const fnBody = (src, marker) => {
    const start = src.indexOf(marker);
    assert.notEqual(start, -1, `missing ${marker}`);
    return src.slice(start, src.indexOf('\n}', start));
};

// ---- 1. the stamp must describe reality ----

test('encodePrivateKey stamps the pepper kind the caller declares, never a hardcoded one', () => {
    assert.match(CRYPTO, /pepperKind: PepperKind = PEPPER_KIND_CURRENT,/);
    const record = fnBody(CRYPTO, 'const storeRecord: PrivateKeyStoreRecord = {');
    // A shorthand property means the value comes from the parameter.
    assert.match(record, /^\s{8}pepperKind,\s*(\/\/.*)?$/m);
    assert.doesNotMatch(record, /pepperKind:\s*PEPPER_KIND_CURRENT/);
});

test('the transparent KDF upgrade carries the matched kind and refuses to move the record id', () => {
    const body = fnBody(STATE, 'const migratePrivateKeyRecord = async (');
    assert.match(body, /pepperKind: PepperKind,/); // parameter, threaded from the resolver
    assert.match(body, /encodePrivateKey\(record\.address, decryptedPk, pin, pepperKind\)/);
    // id = SHA256(material): a KDF-only rewrite must be id-preserving or the wallet is unreachable.
    assert.match(body, /upgraded\.id !== record\.id/);
});

test('unlock reports which material matched and passes that kind down', () => {
    assert.match(STATE, /kind: matchedKind \} = resolved/);
    assert.match(STATE, /migratePrivateKeyRecord\(result, matchedMaterial, pk, matchedKind\)/);
    // The pepper upgrade itself states the destination kind explicitly.
    assert.match(STATE, /encodePrivateKey\(legacy\.address, pk, pin, PEPPER_KIND_CURRENT\)/);
});

// ---- 2. detection has to actually run ----

test('onInstalled reads the pre-update base-info before the version is overwritten, then seeds', () => {
    const prior = BG.indexOf('const priorInfo = await getSealxInfo()');
    const rewrite = BG.indexOf('await initializeSealxInfo()');
    const seed = BG.indexOf('await seedProtectionDetection({ reason: details.reason, priorInfo })');
    assert.ok(prior > -1 && rewrite > -1 && seed > -1, 'all three statements must exist');
    assert.ok(prior < rewrite, 'prior version must be captured BEFORE it is rewritten');
    assert.ok(rewrite < seed, 'the marker is written after base-info exists');
});

// ---- 3. one PIN verification per typed PIN ----

test('only the security-upgrade screen runs the pepper migration', () => {
    assert.match(UPGRADE, /await migrateSessionKey\(pin\)/);
    for (const [name, src] of [['export', EXPORT], ['import', IMPORT], ['reset-pin', RESET]]) {
        assert.doesNotMatch(src, /migrateSessionKey\(/, `${name} must not verify the PIN twice`);
        assert.doesNotMatch(src, /import[^;\n]*migrateSessionKey/, `${name} must not import it`);
    }
    // And the client documents that contract instead of inviting callers.
    assert.match(CLIENT, /CALL THIS ONLY FROM THE UPGRADE SCREEN/);
});

// ---- 4. a backup you cannot open elsewhere is not a backup ----

test('the v2 bundle key stays install-independent (the pepper never enters the file)', () => {
    // `hashPin` mixes in the per-install pepper, which would make the file un-openable after a
    // reinstall or on another machine — the whole reason the envelope is keyed with `hashPinLegacy`.
    // It must be the RAW hash, not wrapped: the import path derives the key from `hashPinLegacy(tpPin)`
    // directly, so an `encodeSession(...)` wrapper here would make every import fail as wrong-password.
    assert.match(EXPORT, /envelopeKey = hashPinLegacy\(recoveryPassword\)/);
    assert.doesNotMatch(EXPORT, /encodeSession\(hashPinLegacy\(recoveryPassword\)/);
    assert.doesNotMatch(EXPORT, /encodeSession\(await hashPin\(/);
    // And the key goes into the self-describing envelope, not the shared session template that still
    // carries sessionId/expire (which is now used ONLY by the legacy reader inside helper.ts).
    assert.match(EXPORT, /encodeBackupV2\(\{/);
    assert.match(EXPORT, /passwordMaterial: envelopeKey/);
    assert.match(EXPORT, /address: session!\.address/);
});

test('import tries the install-independent candidate first, in both bundle paths', () => {
    // Comments between the call and the array are the point of the next line — strip them first.
    const code = BG.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
    const calls = [...code.matchAll(/decodeBackupWithMaterials\(\s*\[([^\]]+)\]/g)].map((m) => m[1]);
    assert.equal(calls.length, 2, 'VERIFY_TEMP_CODE and IMPORT_KEY both dispatch by candidate');
    for (const c of calls) {
        assert.match(c, /^\s*request\.payload\.tpPinLegacy,\s*request\.payload\.tpPin\s*$/);
    }
});
