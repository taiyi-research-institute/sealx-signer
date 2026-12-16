import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// hashPin became async when the pepper moved to a per-install random value stored in
// chrome.storage.local. A missed `await` is catastrophic but quiet: `SHA256(pin + '[object
// Promise]')` produces a valid-looking hex material that matches no record, and the wrong-PIN
// throttle then punishes the user. This scan forbids any un-awaited hashPin call.

const FILES = [
    '../src/core/background/index.ts',
    '../src/entries/popup/components/key-manage/export.tsx',
];

test('every hashPin call site is awaited', () => {
    for (const file of FILES) {
        const src = readFileSync(new URL(file, import.meta.url), 'utf8');
        // Strip comments so prose mentions don't count.
        const noComments = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
        // Every `hashPin(` except the definition (`export const hashPin = async`) must be awaited.
        const re = /hashPin\s*\(/g;
        let m;
        while ((m = re.exec(noComments))) {
            const before = noComments.slice(Math.max(0, m.index - 40), m.index);
            const isDef = /const\s+hashPin\s*=\s*(async\s*)?$/.test(before)
                || /export\s+const\s+hashPin\s*=\s*(async\s*)?$/.test(before);
            if (isDef) continue;
            // Only the direct-call form matters; `hashPin` as a callee in `Promise.all([hashPin(x)])`
            // is allowed because the whole array is awaited — accept when an `await` appears in the
            // enclosing statement (same line or the `await Promise.all` wrapper).
            const line = noComments.slice(noComments.lastIndexOf('\n', m.index) + 1,
                noComments.indexOf('\n', m.index));
            const awaitedInline = /await\s+hashPin\s*\(/.test(line)
                || /await\s+Promise\.all\(\[\s*hashPin/.test(line)
                || /await\s+hashPin/.test(before);
            assert.ok(awaitedInline, `un-awaited hashPin call in ${file}: ${line.trim()}`);
        }
    }
});

test('the async hashPin & sync hashPinLegacy shapes are intact', () => {
    const src = readFileSync(new URL(FILES[0], import.meta.url), 'utf8');
    assert.match(src, /export const hashPin = async \(pin: string\): Promise<string>/);
    assert.match(src, /export const hashPinLegacy = \(pin: string\): string/);
    // hashPin must go through the install pepper, not a hardcoded/env constant.
    assert.match(src, /ensureInstallPepper\(\)/);
    assert.doesNotMatch(src, /VITE_SEALX_KEY/, 'env pepper path must be gone');
    assert.doesNotMatch(src, /VITE_LEGACY_SEALX_KEY/, 'env legacy path must be gone');
    assert.doesNotMatch(src, /SEALX_KEY_VERSION/, 'numeric env version must be gone');
});

test('the legacy public pepper constant stays compiled in', () => {
    const mod = readFileSync(
        new URL('../src/entries/background/utils/install-pepper.js', import.meta.url),
        'utf8',
    );
    // 64-hex literal — the only thing that can locate pre-install-pepper records.
    assert.match(mod, /LEGACY_PEPPER = '[0-9a-f]{64}'/);
    assert.match(mod, /7f35d4e45d3724baa39beb35202c6955a55e24fff815335c4c72b86d3b8ffa7c/);
});
