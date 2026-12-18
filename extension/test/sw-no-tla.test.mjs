import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// Chrome forbids top-level await in SERVICE WORKER scripts. The SW's whole module graph is parsed
// with TLA disallowed, so a single module-scope `await` fails registration outright —
// "Service worker registration failed. Status code: 3" — with NO JavaScript error to find anywhere,
// and the background (bind, sign, login, the panel relay) never starts. backup-v2.js's AEAD probe
// shipped exactly this shape (`await assertAeadWorks()` at module scope) and bricked every build.
//
// The guard is a source scan of every directory the background can import. Codebase invariant it
// relies on: statements inside a function are always indented, so a top-level await is always the
// first token of a line at column 0.

const SW_ROOTS = [
    '../src/entries/background', // the SW itself
    '../src/core/background',
    '../src/core/state',
    '../src/core/utils',
    '../src/core/security',
    '../src/core/request-cache',
    '../src/providers',
    '../packages/sealx-message/src',
    '../packages/sealx-core/src',
];

// A top-level await starts the line: a bare `await`, a `for await`, or a module-scope binding whose
// initializer awaits (single line, the only shape our style produces for a module const).
const TLA_LINE = [
    /^await\b/,
    /^for\s+await\b/,
    /^(?:export\s+)?(?:const|let|var)\s+[^=\n]+=\s*[^\n]*\bawait\b/,
    /^(?:export\s+)?default\s+await\b/,
];

const sources = [];
const collect = (dir) => {
    let entries;
    try {
        entries = readdirSync(dir);
    } catch {
        return; // a root that no longer exists fails the test below instead of silently shrinking
    }
    for (const name of entries) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) {
            collect(full);
        } else if (/\.(ts|tsx|js)$/.test(name) && !name.endsWith('.d.ts')) {
            sources.push(full);
        }
    }
};
for (const root of SW_ROOTS) collect(new URL(root, import.meta.url).pathname);

test('the SW scan actually saw the background sources', () => {
    // If someone restructures directories, a scan that finds nothing must not report success.
    assert.ok(sources.length > 40, `expected the scan to cover the background sources, saw ${sources.length} files`);
    assert.ok(
        sources.some((f) => f.endsWith('entries/background/index.ts') || f.endsWith('entries/background\\index.ts')),
        'scan must include the SW entry module',
    );
});

test('no module reachable from the background service worker uses top-level await', () => {
    for (const file of sources) {
        // Strip comments (block + line) so prose like "// await it before ..." cannot match.
        const src = readFileSync(file, 'utf8')
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/^\s*\/\/.*$/gm, '');
        for (const line of src.split('\n')) {
            if (TLA_LINE.some((re) => re.test(line))) {
                assert.fail(
                    `top-level await in ${file.replace(/\\/g, '/').split('/extension/')[1] || file}: "${line.trim()}" — ` +
                    'Chrome refuses to register a service worker whose module graph contains one (status code 3). ' +
                    'Move the work into an async function and await it at the call site (or in an event handler).',
                );
            }
        }
    }
});
