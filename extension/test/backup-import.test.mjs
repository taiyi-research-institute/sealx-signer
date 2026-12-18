import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    IMPORT_ERROR_CODES,
    decodeAnyBackup,
} from '../src/entries/background/utils/backup-import.js';
import {
    backupErrorCode,
    classifyBackup,
    decodeBackupV2,
    encodeBackupV2,
} from '../src/entries/background/utils/backup-v2.js';

// The import dispatcher. Its job is to decide the FORMAT (structurally, for free) before spending
// ~1.9M PBKDF2 rounds, and to say WHY a file was refused instead of the old catch-all "Temporary code
// error" — which was the same message for a wrong password, a truncated file and a non-backup.

const PW = 'a'.repeat(64);
const OTHER_PW = 'b'.repeat(64);
const ADDRESS = '0xAbC0000000000000000000000000000000000001';
const PRIVATE_KEY = '0x' + '11'.repeat(32);

/** A v1-shaped file: hex(JSON({salt, iv, encrypted})). Only its outside matters here. */
const v1File = (inner = 'aaaa') => Buffer.from(JSON.stringify({ salt: '00'.repeat(16), iv: 'AAAA', encrypted: inner })).toString('hex');

const v2File = () => encodeBackupV2({
    privateKey: PRIVATE_KEY, address: ADDRESS, passwordMaterial: PW, createdAt: 1,
});

/** decodeV1 stands in for the real sealx-core path, which cannot run in a node test. */
const deps = (over = {}) => {
    // A v1 decode failure has two causes in the real path: a wrong password (which is just a failed
    // decrypt) and a structural fault. The stand-in distinguishes them the same way the real one does.
    const V1_CORRUPT = 'v1-structural-fault';
    const decodeV1 = async (text, material) => {
        if (material !== PW) throw new Error('could not decrypt');
        return { privateKey: PRIVATE_KEY, address: ADDRESS };
    };
    return {
        classify: classifyBackup,
        decodeV2: decodeBackupV2,
        decodeV1,
        // Mirrors what the background adapter must do: inspect the error EXPLICITLY. A plain
        // Error('could not decrypt') is a wrong password, never corruption — treating it as corrupt
        // (which backupErrorCode's default would) is exactly the bug this dispatcher exists to kill.
        classifyError: (err) => {
            if (err instanceof Error && err.message === V1_CORRUPT) return 'corrupted';
            if (err && err.name === 'BackupError') {
                if (err.code === 'corrupted') return 'corrupted';
                if (err.code === 'unsupported-format') return 'unsupported-format';
            }
            return null;
        },
        ...over,
    };
};

test('a v2 file imports on the v2 path', async () => {
    const res = await decodeAnyBackup(await v2File(), [PW], deps());
    assert.deepEqual(res, { ok: true, privateKey: PRIVATE_KEY, address: ADDRESS, format: 'v2' });
});

test('a v1 file still imports, through the legacy path', async () => {
    const res = await decodeAnyBackup(v1File(), [PW], deps());
    assert.deepEqual(res, { ok: true, privateKey: PRIVATE_KEY, address: ADDRESS, format: 'v1' });
});

test('the format decides which decoder runs — a v1 file never touches decodeV2', async () => {
    const calls = [];
    const spy = (name, fn) => (...args) => { calls.push(name); return fn(...args); };
    const res = await decodeAnyBackup(v1File(), [PW], deps({
        decodeV2: spy('v2', decodeBackupV2),
        decodeV1: spy('v1', deps().decodeV1),
    }));
    assert.equal(res.ok, true);
    assert.deepEqual(calls, ['v1']);
});

test('a wrong password is reported as a wrong password', async () => {
    const res = await decodeAnyBackup(v1File(), [OTHER_PW], deps());
    assert.deepEqual(res, { ok: false, code: 'wrong-password' });
});

test('each material is tried, in order, so an old or re-exported file still opens', async () => {
    const tried = [];
    const res = await decodeAnyBackup(await v2File(), ['install'.concat('0'), PW], deps({
        decodeV2: async (text, material) => { tried.push(material); return decodeBackupV2(text, material); },
    }));
    assert.equal(res.ok, true);
    assert.deepEqual(tried, ['install0', PW], 'both candidates attempted, first one first');
});

test('a damaged file is reported as damaged, before any password is blamed', async () => {
    // Truncated v2: structural, and it stays structural however many materials are offered.
    const broken = JSON.parse(await v2File());
    broken.cipher.ct = broken.cipher.ct.slice(0, 6);
    const res = await decodeAnyBackup(JSON.stringify(broken), [PW, OTHER_PW], deps());
    assert.deepEqual(res, { ok: false, code: 'corrupted' });
});

test('a file that is not a backup at all is unsupported, not corrupt and not attempted', async () => {
    let attempted = false;
    const guess = async () => { attempted = true; throw new Error('should not run'); };
    // Strings that are not backups at all: a foreign format, refused without a single PBKDF2 round.
    for (const text of ['hello world', '{"foo":1}']) {
        const res = await decodeAnyBackup(text, [PW], deps({ decodeV2: guess, decodeV1: guess }));
        assert.deepEqual(res, { ok: false, code: 'unsupported-format' }, `for ${text}`);
    }
    // Non-strings and an empty file are "nothing to decode", which is damage, not a foreign format.
    // (The import screen catches an empty file earlier; the dispatcher must not rely on that.)
    for (const text of ['', 42, null, undefined]) {
        const res = await decodeAnyBackup(text, [PW], deps({ decodeV2: guess, decodeV1: guess }));
        assert.deepEqual(res, { ok: false, code: 'corrupted' }, `for ${JSON.stringify(text)}`);
    }
    assert.equal(attempted, false, 'an unrecognized file must never be guessed at');
});

test('a newer format is refused rather than decrypted with the wrong key', async () => {
    const fromTheFuture = JSON.stringify({ magic: 'SEALX-EXP', formatVersion: 99, kdf: {}, cipher: {} });
    const res = await decodeAnyBackup(fromTheFuture, [PW], deps());
    assert.deepEqual(res, { ok: false, code: 'unsupported-format' });
});

test('no materials means no attempt, and the result is a password verdict', async () => {
    for (const materials of [[], [undefined], [''], null, undefined]) {
        const res = await decodeAnyBackup(await v2File(), materials, deps());
        assert.deepEqual(res, { ok: false, code: 'wrong-password' });
    }
});

test('a decoder that returns nothing is a miss, not a crash', async () => {
    const res = await decodeAnyBackup(await v2File(), [PW], deps({ decodeV2: async () => null }));
    assert.deepEqual(res, { ok: false, code: 'wrong-password' });
    const falsy = await decodeAnyBackup(await v2File(), [PW], deps({ decodeV2: async () => ({ privateKey: '' }) }));
    assert.deepEqual(falsy, { ok: false, code: 'wrong-password' });
});

test('the code list is the contract the panel switch is written against', () => {
    assert.deepEqual([...IMPORT_ERROR_CODES], ['unsupported-format', 'corrupted', 'wrong-password']);
    // The blanket message that said all three of those were the same thing must be gone: it is what
    // sent people hunting for a password when the file was actually damaged.
    const IMPORT_TSX = readFileSync(
        new URL('../src/entries/popup/components/key-manage/import.tsx', import.meta.url), 'utf8',
    );
    assert.doesNotMatch(IMPORT_TSX, /Temporary code error/);
    // And the translated verdict must reach the user: a legacy (v1) bundle cannot say which wallet it
    // holds, so the login step has to warn before it replaces the current one; and a WRONG PASSWORD
    // must be told apart from a damaged FILE (the old blanket message could not).
    assert.match(IMPORT_TSX, /result\.format === 'v1'/);
    assert.match(IMPORT_TSX, /legacyBundle/);
    assert.match(IMPORT_TSX, /could not be opened/);
    assert.match(IMPORT_TSX, /code === 'wrong-password'/);
    assert.match(IMPORT_TSX, /Incorrect recovery password/);
});
