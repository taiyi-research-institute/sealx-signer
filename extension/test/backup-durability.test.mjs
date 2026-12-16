import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Guard for the export/import backup-durability fixes (H4/H5).
const DRIVE = readFileSync(
    new URL('../src/core/google/drive.ts', import.meta.url),
    'utf8',
);
const EXPORT = readFileSync(
    new URL('../src/entries/popup/components/key-manage/export.tsx', import.meta.url),
    'utf8',
);

test('Drive upload never deletes the previous backup before the new one lands', () => {
    // Contract in uploadFile: upload (POST) → on success deleteExistingFile → renameFile.
    const start = DRIVE.indexOf('async uploadFile(');
    assert.ok(start > -1, 'uploadFile exists');
    const body = DRIVE.slice(start, DRIVE.indexOf('\n    async ', start + 1));
    const iPost = body.indexOf('uploadType=multipart');
    const iDelete = body.indexOf('deleteExistingFile(');
    const iRename = body.indexOf('renameFile(');
    assert.ok(iPost > -1 && iDelete > -1, 'upload + delete present');
    assert.ok(iPost < iDelete, 'upload must happen BEFORE deleteExistingFile');
    // delete must sit after the ok check, i.e. only on a successful upload.
    const iOkThrow = body.indexOf('response.ok');
    assert.ok(iOkThrow > -1 && iOkThrow < iDelete, 'delete is gated on response.ok');
    assert.ok(iRename > iDelete, 'rename into final name after delete');
});

test('local export no longer truncates sealx.key at directory-selection time', () => {
    // `getFileHandle` for sealx.key must not be called in the directory picker callback.
    assert.doesNotMatch(
        EXPORT,
        /onSelectDir[\s\S]{0,400}getFileHandle\('sealx\.key'/,
        'creating sealx.key at selection time truncates an existing backup before export',
    );
});

test('state.pkHex fails loudly instead of returning an empty bundle', () => {
    const STATE = readFileSync(
        new URL('../src/entries/background/state/index.ts', import.meta.url),
        'utf8',
    );
    const start = STATE.indexOf('export const pkHex');
    const body = STATE.slice(start, STATE.indexOf('\n}', start));
    assert.doesNotMatch(body, /:\s*''\s*$/m, 'no silent empty-string return');
    assert.match(body, /if \(!pk\)[\s\S]{0,80}throw new PinError\(\)/);
});

test('dead plaintext-key uploader stays deleted', () => {
    const HELPER = readFileSync(
        new URL('../src/core/utils/helper.ts', import.meta.url),
        'utf8',
    );
    assert.doesNotMatch(HELPER, /exportPrivateKeyToGoogleDrive/);
});

