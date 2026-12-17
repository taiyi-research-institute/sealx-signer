import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decideLandingRoute } from '../src/entries/popup/utils/initial-route.js';

const NOW = 1_700_000_000_000;

test('a wallet-less install lands on /initialize', () => {
    assert.equal(decideLandingRoute({ address: '', session: null, now: NOW, hash: '#/' }), '#/initialize');
    assert.equal(decideLandingRoute({ address: null, session: null, now: NOW, hash: '' }), '#/initialize');
});

test('an expired (or missing) session with a wallet lands on /login — not Home', () => {
    assert.equal(decideLandingRoute({ address: '0xabc', session: null, now: NOW, hash: '#' }), '#/login');
    assert.equal(
        decideLandingRoute({ address: '0xabc', session: { expire: NOW - 1 }, now: NOW, hash: '#/' }),
        '#/login',
        'a session whose expire is in the past is invalid',
    );
});

test('a live session stays put — the request routes the rest', () => {
    assert.equal(decideLandingRoute({ address: '0xabc', session: { expire: NOW + 5000 }, now: NOW, hash: '#/' }), '');
});

test('a deep link the background already set is never overridden', () => {
    for (const hash of ['#/task-home', '#/task-detail', '#/bind-pubkey', '#/login', '#/security-upgrade']) {
        assert.equal(
            decideLandingRoute({ address: '0xabc', session: null, now: NOW, hash }),
            '',
            `${hash} must be honoured, not bounced to /login before the request resolves`,
        );
    }
});

test('expire exactly now is treated as expired (not a one-frame race into a dead session)', () => {
    assert.equal(decideLandingRoute({ address: '0xabc', session: { expire: NOW }, now: NOW, hash: '#/' }), '#/login');
});

// The fix only holds if the hash is set BEFORE the hash router is constructed. The router is created at
// Routes.tsx module scope, reached only through App.tsx — so App must be a DYNAMIC import that runs after
// decideInitialRoute(). A future refactor back to a static top-level `import App` would silently reintroduce
// the Home flash, because navigate() commits in a startTransition that always loses to the urgent
// reveal. This test pins the ordering that makes the fix real.
test('main.tsx decides the route before it imports (and creates) the router', () => {
    const main = readFileSync(new URL('../src/entries/popup/main.tsx', import.meta.url), 'utf8');
    assert.doesNotMatch(
        main,
        /^\s*import\s+App\s+from\s+['"]\.\/App['"]/m,
        'App must NOT be imported statically at top level — that creates the router before the hash is decided',
    );
    assert.match(main, /await import\(['"]\.\/App\.tsx['"]\)/, 'App must be imported dynamically, after decideInitialRoute()');
    // The decide step must be awaited (its promise chained into) before that dynamic import.
    const decideIdx = main.indexOf('decideInitialRoute()');
    const importIdx = main.indexOf("import('./App.tsx')");
    assert.ok(decideIdx > -1 && importIdx > decideIdx, 'route must be decided before App is imported');
});
