import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The panel hides the whole router subtree behind a <Loading/> overlay while `initializing` is true,
// then reveals it at whatever the current hash is (Home, '#/'). If we CLEAR `initializing` BEFORE the
// route decision is applied, Home paints for one commit and the redirect effect lands on /login the
// next one — the "home page flashes, then login" the user sees on the first open after an idle,
// expired session. The fix is an ordering invariant: decide the route, THEN reveal. This test pins it
// in the source, because the bug is one statement of ordering that a render-timing unit test can't
// cheaply catch.

const SRC = readFileSync(
    new URL('../src/providers/RequestContextProvider.tsx', import.meta.url),
    'utf8',
).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const slice = (from, to) => {
    const a = SRC.indexOf(from);
    assert.ok(a > -1, `anchor not found: ${from}`);
    const b = to ? SRC.indexOf(to, a) : SRC.length;
    return SRC.slice(a, b > -1 ? b : SRC.length);
};

test('a live request is routed BEFORE the subtree is revealed', () => {
    const body = slice('const handleRequest = useCallback(', 'const initializeApplication = useCallback');
    assert.match(
        body,
        /routeByRequest\(req\);[\s\S]*?setInitializing\(false\);/,
        'handleRequest must call routeByRequest(req) before clearing initializing',
    );
});

test('no reveal-to-Loading is immediately followed by a /login redirect (reveal, then route)', () => {
    // The anti-pattern: setInitializing(false) and THEN navigate('/login') in the same branch. That is
    // precisely one painted Home frame before the redirect. Zero such occurrences may remain.
    const offenders = [...SRC.matchAll(/setInitializing\(false\);[\s\S]{0,320}?navigate\('\/login'/g)];
    assert.equal(
        offenders.length,
        0,
        `found reveal-then-login ordering (${offenders.length}): the redirect must precede clearing initializing`,
    );
});

test('the button-open cache-miss routes by session, never blind to Home', () => {
    const body = slice('request cache miss fallback', 'No cached request, check session');
    assert.match(body, /isSessionValid\(/, 'the fallback must check the live session');
    assert.match(body, /navigate\('\/login', \{ replace: true \}\)/, 'an invalid session must land on /login');
});
