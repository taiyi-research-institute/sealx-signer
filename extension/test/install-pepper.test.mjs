import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
    PEPPER_STORAGE_KEY,
    PEPPER_BYTES,
    normalizePepper,
    bytesToHex,
    createPepper,
    readInstallPepper,
    ensureInstallPepper,
    __resetForTests,
} from '../src/entries/background/utils/install-pepper.js';

const fakeStorage = (initial = {}) => {
    const data = { ...initial };
    return {
        _data: data,
        async get(key) { return key in data ? { [key]: data[key] } : {}; },
        async set(items) { Object.assign(data, items); },
    };
};

const fixedRandom = (byte) => (n) => new Uint8Array(n).fill(byte);

beforeEach(() => __resetForTests());

test('normalizePepper accepts only 64-char lowercase hex', () => {
    assert.equal(normalizePepper('a'.repeat(64)), 'a'.repeat(64));
    assert.equal(normalizePepper('A'.repeat(64)), '', 'uppercase rejected (we only ever write lowercase)');
    assert.equal(normalizePepper('a'.repeat(63)), '');
    assert.equal(normalizePepper('g'.repeat(64)), '');
    assert.equal(normalizePepper(''), '');
    assert.equal(normalizePepper(null), '');
    assert.equal(normalizePepper(123), '');
});

test('bytesToHex / createPepper produce 64-hex', () => {
    assert.equal(bytesToHex(new Uint8Array([0, 15, 255])), '000fff');
    const p = createPepper(fixedRandom(0xab));
    assert.equal(p, 'ab'.repeat(PEPPER_BYTES));
    assert.equal(p.length, 64);
});

test('createPepper rejects a bad random source', () => {
    assert.throws(() => createPepper(() => new Uint8Array(4)), /PEPPER_BYTES/);
});

test('readInstallPepper returns "" when absent or invalid', async () => {
    assert.equal(await readInstallPepper(fakeStorage()), '');
    assert.equal(await readInstallPepper(fakeStorage({ [PEPPER_STORAGE_KEY]: 'nope' })), '');
    const ok = 'b'.repeat(64);
    assert.equal(await readInstallPepper(fakeStorage({ [PEPPER_STORAGE_KEY]: ok })), ok);
});

test('readInstallPepper PROPAGATES a storage error instead of reporting "absent"', async () => {
    // The whole H1 defect: '' on error is indistinguishable from "no pepper", so the caller mints a
    // new one over the old. A failed read must throw so the caller can tell the two apart.
    const storage = { async get() { throw new Error('storage down'); } };
    await assert.rejects(() => readInstallPepper(storage), /storage down/);
});

test('ensureInstallPepper does NOT regenerate when the read fails (no silent re-key)', async () => {
    const existing = '22'.repeat(32);
    const data = { [PEPPER_STORAGE_KEY]: existing };
    let fail = true;
    const storage = {
        async get(key) { if (fail) throw new Error('storage down'); return key in data ? { [key]: data[key] } : {}; },
        async set(items) { Object.assign(data, items); },
    };
    // A transient read failure must surface, not overwrite the stored pepper with a fresh one.
    await assert.rejects(() => ensureInstallPepper({ storage, randomBytes: fixedRandom(0x33) }), /storage down/);
    assert.equal(data[PEPPER_STORAGE_KEY], existing, 'the existing pepper must survive the failed read');
});

test('ensureInstallPepper generates and PERSISTS a fresh pepper', async () => {
    const storage = fakeStorage();
    const p = await ensureInstallPepper({ storage, randomBytes: fixedRandom(0xcd) });
    assert.equal(p, 'cd'.repeat(32));
    assert.equal(storage._data[PEPPER_STORAGE_KEY], p, 'written to storage before returning');
});

test('ensureInstallPepper is idempotent: returns the stored pepper, does not regenerate', async () => {
    const existing = '11'.repeat(32);
    const storage = fakeStorage({ [PEPPER_STORAGE_KEY]: existing });
    const p = await ensureInstallPepper({ storage, randomBytes: fixedRandom(0xee) });
    assert.equal(p, existing);
});

test('ensureInstallPepper is single-flight: concurrent callers share one generated value', async () => {
    const storage = fakeStorage();
    let calls = 0;
    const randomBytes = (n) => { calls++; return new Uint8Array(n).fill(0x77); };
    const [a, b, c] = await Promise.all([
        ensureInstallPepper({ storage, randomBytes }),
        ensureInstallPepper({ storage, randomBytes }),
        ensureInstallPepper({ storage, randomBytes }),
    ]);
    assert.equal(a, b);
    assert.equal(b, c);
    assert.equal(calls, 1, 'pepper generated exactly once');
});

test('a failed ensure is not memoized (retryable)', async () => {
    let fail = true;
    const data = {};
    const storage = {
        async get(key) { if (fail) throw new Error('storage down'); return key in data ? { [key]: data[key] } : {}; },
        async set(items) { if (fail) throw new Error('storage down'); Object.assign(data, items); },
    };
    await assert.rejects(() => ensureInstallPepper({ storage, randomBytes: fixedRandom(1) }), /storage down/);
    fail = false;
    const p = await ensureInstallPepper({ storage, randomBytes: fixedRandom(1) });
    assert.equal(p, '01'.repeat(32));
});

test('ensureInstallPepper refuses to proceed without a storage area', async () => {
    await assert.rejects(() => ensureInstallPepper({ randomBytes: fixedRandom(1) }), /unavailable/);
});
