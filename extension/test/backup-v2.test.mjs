import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    BACKUP_FORMAT_VERSION,
    BACKUP_ITERATIONS,
    BACKUP_MAGIC,
    backupErrorCode,
    buildHeaderAad,
    classifyBackup,
    decodeBackupV2,
    encodeBackupV2,
} from '../src/entries/background/utils/backup-v2.js';

// The v2 backup envelope. This is the highest-risk file in the repo: every existing v1 backup has to
// keep importing, and a v2 backup is the user's only copy of a key. Two classes of invariant below:
//   1. the format is self-describing and tamper-evident (a swapped/edited file is refused, not imported);
//   2. nothing that expires is baked into it — no session id, no expiry, no per-install pepper.

const PW = 'a'.repeat(64);          // stand-in for hashPinLegacy(tpPin)
const OTHER_PW = 'b'.repeat(64);
const ADDRESS = '0xAbC0000000000000000000000000000000000001';
const PRIVATE_KEY = '0x' + '11'.repeat(32);

/** Deterministic CSPRNG so the produced bytes are inspectable. */
const fixedRandom = (bytes) => (length) => {
    const out = new Uint8Array(length);
    out.fill(7);
    return out;
};

const encode = (over = {}) => encodeBackupV2({
    privateKey: PRIVATE_KEY, address: ADDRESS, passwordMaterial: PW,
    createdAt: 1_700_000_000_000, random: fixedRandom(),
    ...over,
});

const parse = (text) => JSON.parse(text);

test('a v2 file is plain, self-describing JSON and readable without this module', async () => {
    const file = await encode();
    // Rule 1: a human (or a future tool) can identify the file without knowing our code.
    assert.equal(file.slice(0, 12), '{"magic":"SE');
    const env = parse(file);
    assert.equal(env.magic, BACKUP_MAGIC);
    assert.equal(env.formatVersion, BACKUP_FORMAT_VERSION);
    assert.equal(env.kdf.mode, 'pbkdf2-sha256');
    // Rule 2: the work factor travels WITH the file, so it can be raised later for new files only.
    assert.equal(env.kdf.iterations, BACKUP_ITERATIONS);
    assert.ok(BACKUP_ITERATIONS >= 600_000, 'v2 must not ship weaker than the v2 record KDF');
    assert.equal(env.wallet.address, ADDRESS);
    assert.equal(env.cipher.alg, 'AES-GCM');
    assert.equal(env.plaintext, 'wallet-json');
    assert.equal(env.createdAt, 1_700_000_000_000);
    // Rule 3: nothing session-scoped leaks into the header.
    for (const forbidden of ['sessionId', 'expire', 'host', 'userId', 'pepper', 'pkKdf']) {
        assert.equal(file.includes(forbidden), false, `${forbidden} must not appear in a v2 backup`);
    }
});

test('round-trips the wallet, and only with the right password', async () => {
    const file = await encode();
    const out = await decodeBackupV2(file, PW);
    assert.deepEqual(out, { privateKey: PRIVATE_KEY, address: ADDRESS });
    await assert.rejects(() => decodeBackupV2(file, OTHER_PW), (e) => backupErrorCode(e) === 'wrong-password');
});

test('two exports of the same wallet differ (fresh salt and IV every time)', async () => {
    const a = await encode();
    const b = await encode({ random: (length) => new Uint8Array(length).fill(9) });
    assert.notEqual(parse(a).kdf.salt, parse(b).kdf.salt);
    assert.notEqual(parse(a).cipher.iv, parse(b).cipher.iv);
    assert.notEqual(parse(a).cipher.ct, parse(b).cipher.ct);
});

test('no CSPRNG means no backup (never a weak random salt)', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    const realCrypto = globalThis.crypto;
    try {
        // Keep crypto.subtle (needed for the cipher) but remove getRandomValues. This call deliberately
        // does NOT inject a random source, so it exercises the default CSPRNG path.
        Object.defineProperty(globalThis, 'crypto', {
            value: { subtle: realCrypto.subtle }, configurable: true,
        });
        await assert.rejects(
            () => encodeBackupV2({ privateKey: PRIVATE_KEY, address: ADDRESS, passwordMaterial: PW }),
            /secure random source/,
        );
    } finally {
        Object.defineProperty(globalThis, 'crypto', descriptor);
    }
    assert.equal(globalThis.crypto.getRandomValues instanceof Function, true, 'restored');
    assert.equal(parse(await encode()).cipher.ct.length > 0, true);
});

// ---- tamper evidence: the header is authenticated ----

test('a swapped ciphertext is refused (this is what imported the wrong key before)', async () => {
    // Same address, same password, different key material: an attacker swaps in a valid ciphertext
    // from another wallet. Each export has its own IV, which is what makes this the realistic case.
    const victim = await encode();
    const attacker = await encode({
        privateKey: '0x' + '22'.repeat(32),
        random: (length) => new Uint8Array(length).fill(9),
    });
    const mixed = parse(victim);
    mixed.cipher.ct = parse(attacker).cipher.ct;
    // Now provably 'corrupted', not "wrong password": the whole-file integrity checksum no longer
    // matches, so the damage is detected before any PBKDF2 round.
    await assert.rejects(
        () => decodeBackupV2(JSON.stringify(mixed), PW),
        (e) => backupErrorCode(e) === 'corrupted',
    );
    // Positive control: the untouched file still opens, so the rejection above is about the splice.
    assert.deepEqual(await decodeBackupV2(victim, PW), { privateKey: PRIVATE_KEY, address: ADDRESS });
});

test('a single flipped ciphertext byte is reported as damaged, not as a wrong password', async () => {
    // The case this exists for: a file damaged in transit must not make the user re-type a good
    // password ("wrong password") or hunt for another file — it is provably the FILE.
    const file = await encode();
    const env = parse(file);
    const ct = env.cipher.ct;
    const flipped = ct.slice(0, ct.length - 2) + (ct.slice(-2) === 'AA' ? 'AB' : 'AA');
    env.cipher.ct = flipped;
    await assert.rejects(
        () => decodeBackupV2(JSON.stringify(env), PW),
        (e) => backupErrorCode(e) === 'corrupted',
    );
});

test('an edited header address is refused instead of imported under the wrong identity', async () => {
    const file = await encode();
    const edited = JSON.parse(file);
    edited.wallet.address = '0xDead000000000000000000000000000000000999';
    // The integrity checksum covers the address too, so the edit is caught up front as damage.
    await assert.rejects(
        () => decodeBackupV2(JSON.stringify(edited), PW),
        (e) => backupErrorCode(e) === 'corrupted',
    );
});

test('an edited KDF iteration count cannot downgrade the file silently', async () => {
    const file = await encode();
    const downgraded = JSON.parse(file);
    // Below the floor (100k) — refused as corrupt, not silently opened with weak work.
    downgraded.kdf.iterations = 50_000;
    await assert.rejects(
        () => decodeBackupV2(JSON.stringify(downgraded), PW),
        (e) => backupErrorCode(e) === 'corrupted',
    );
});

test('a truncated ciphertext is refused as corrupted, not as a wrong password', async () => {
    const file = await encode();
    const cut = JSON.parse(file);
    cut.cipher.ct = cut.cipher.ct.slice(0, 8);
    await assert.rejects(() => decodeBackupV2(JSON.stringify(cut), PW), (e) => backupErrorCode(e) === 'corrupted');
});

test('the AAD is exactly the tainted fields, so a reader cannot disagree with this build', async () => {
    const file = await encode();
    const env = parse(file);
    assert.equal(
        buildHeaderAad(env),
        `${BACKUP_MAGIC}|${BACKUP_FORMAT_VERSION}|pbkdf2-sha256|${BACKUP_ITERATIONS}|${env.kdf.salt}|wallet-json|${ADDRESS}`,
    );
});

// ---- refusal is explicit, never a silent fallback ----

test('an unknown magic/version/mode is unsupported, not corrupted and not guessed at', async () => {
    const file = await encode();
    const cases = [
        ['magic', (e) => { e.magic = 'SEALX-XXX'; }],
        ['version', (e) => { e.formatVersion = 3; }],
        ['kdf mode', (e) => { e.kdf.mode = 'scrypt'; }],
        ['plaintext', (e) => { e.plaintext = 'something-else'; }],
        ['cipher', (e) => { e.cipher.alg = 'AES-CBC'; }],
    ];
    for (const [name, mutate] of cases) {
        const env = parse(file);
        mutate(env);
        await assert.rejects(
            () => decodeBackupV2(JSON.stringify(env), PW),
            (err) => backupErrorCode(err) === 'unsupported-format',
            `${name} must be rejected as unsupported-format`,
        );
    }
});

test('structural garbage is corrupted rather than silently attempted', async () => {
    // Every one of these must be refused, NOT attempted with a guessed-at key. A backend error that
    // leaks through here would be an oracle for the format; the code must be one of ours.
    for (const bad of ['not json', '{}', 'null', '"a string"', '[]', '', '   ']) {
        await assert.rejects(
            () => decodeBackupV2(bad, PW),
            (e) => {
                assert.ok(
                    ['corrupted', 'unsupported-format'].includes(backupErrorCode(e)),
                    `unexpected code for ${JSON.stringify(bad)}: ${backupErrorCode(e)} (${e.message})`,
                );
                return true;
            },
        );
    }
});

// ---- classification: three generations, decided without decrypting ----

test('classification is structural, so an import can dispatch before spending PBKDF2', () => {
    const v1 = 'ab'.repeat(64);                     // hex(JSON({salt,iv,encrypted}))
    assert.equal(classifyBackup(v1), 'v1');
    assert.equal(classifyBackup('{"salt":"x","iv":"y","encrypted":"z"}'), 'unknown', 'v1 was hex-wrapped');
    assert.equal(classifyBackup('{"magic":"SEALX-EXP","formatVersion":2}'), 'v2');
    assert.equal(classifyBackup('  {"magic":"SEALX-EXP","formatVersion":2}  '), 'v2', 'whitespace tolerant');
    // Our magic at ANOTHER version is its own answer: the caller must be able to say "this backup needs
    // a newer SealX" rather than "wrong password".
    assert.equal(classifyBackup('{"magic":"SEALX-EXP","formatVersion":3}'), 'unsupported');
    assert.equal(classifyBackup('{"magic":"SEALX-EXP"}'), 'unsupported');
    for (const bad of [null, undefined, 42, {}, '', 'hello', 'xyz', 'abc', '{}']) {
        assert.equal(classifyBackup(bad), 'unknown');
    }
});

test('an iteration count outside sane bounds is refused on both sides', async () => {
    await assert.rejects(() => encode({ iterations: 1000 }), /implausible/);
    await assert.rejects(() => encode({ iterations: 50_000_000 }), /implausible/);
    const file = await encode();
    for (const bad of [0, -1, 1_000, 1e9, 600_000.5, '600000']) {
        const env = parse(file);
        env.kdf.iterations = bad;
        await assert.rejects(() => decodeBackupV2(JSON.stringify(env), PW), (e) => backupErrorCode(e) === 'corrupted');
    }
});

test('encode refuses to build a backup it cannot restore', async () => {
    await assert.rejects(() => encode({ privateKey: '' }), /privateKey/);
    await assert.rejects(() => encode({ address: '' }), /address/);
    await assert.rejects(() => encode({ passwordMaterial: '' }), /passwordMaterial/);
    const file = await encode();
    await assert.rejects(
        () => decodeBackupV2(file, ''),
        (e) => backupErrorCode(e) === 'corrupted',
    );
    await assert.rejects(() => decodeBackupV2(false, PW), (e) => backupErrorCode(e) === 'corrupted');
});
