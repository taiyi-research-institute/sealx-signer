import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The initialize screen runs the real key generation concurrently with a 3–5s progress animation,
// and the animation's completion callback used to own the navigation. That coupling meant a FAILED
// generation still replaced the route to /initialized once the bar filled: the user read
// "Initialization failed", then landed on the success screen with no wallet behind it.
// The side panel cannot be driven by Playwright (test/e2e/README.md), so this pins the ordering in
// source instead.

const INIT = readFileSync(
    new URL('../src/entries/popup/components/initialize/index.tsx', import.meta.url), 'utf8',
);

const body = () => {
    const start = INIT.indexOf('const runInitialization');
    assert.ok(start > -1, 'runInitialization must exist');
    const end = INIT.indexOf('} catch (error) {', start);
    assert.ok(end > start, 'the try body must exist');
    return INIT.slice(start, end);
};

test('a failed initialization stops before the success route', () => {
    const src = body();
    const resolved = src.indexOf('const [initSuccess]');
    const bail = src.indexOf('if (!initSuccess)');
    const nav = src.indexOf("navigate('/initialized'");
    assert.ok(resolved > -1 && bail > -1 && nav > -1, 'resolution, guard and navigation all exist');
    assert.ok(bail < nav, 'the failure guard must run before navigation');
    assert.ok(resolved < bail, 'the guard must see the settled result, not the promise');
    // It must be the interval callback's early return, not a restructure that drops navigation
    // for the success path too.
    const insideInterval = src.indexOf('progress >= 100');
    assert.ok(insideInterval > -1, 'the animation completion branch exists');
    const guard = src.indexOf('if (!initSuccess) {', insideInterval);
    assert.ok(guard > -1, 'the guard sits inside the completion branch');
    assert.match(src.slice(guard, guard + 900), /if \(!initSuccess\) \{[^}]*return;/,
        'the guard must contain only its explanation and the early return');
    assert.ok(
        src.indexOf('await new Promise', guard) - guard < 900,
        'the success path must continue immediately after the guard',
    );
    const successNav = src.slice(nav).split('\n').slice(0, 4).join(' ');
    assert.match(successNav, /\/initialized/, 'the success path still navigates');
});

test('initialization failure is reported to the user and unlocked for a retry', () => {
    const src = INIT.slice(INIT.indexOf('if (!initSuccess) {'), INIT.indexOf('// 进度条动画'));
    assert.match(src, /setInitError\(/);
    assert.match(src, /setIsInitializing\(false\)/, 'the screen must leave its busy state on failure');
    assert.match(src, /Please press any key to try again/);
});

test('the PIN policy is applied before any key material is created', () => {
    // The weak-PIN acknowledgement has to gate runInitialization itself — if it only gated the
    // button, the dialog would be decorative because this screen auto-submits on the 6th character.
    const handler = INIT.slice(INIT.indexOf('const handleConfirmPassword'), INIT.indexOf('const acceptWeakPin'));
    assert.ok(handler.length > 20, 'handleConfirmPassword exists before acceptWeakPin');
    const check = handler.indexOf("evaluatePin(value).level === 'weak'");
    const run = handler.indexOf('runInitialization(value)');
    assert.ok(check > -1 && run > -1, 'both the check and the call exist');
    assert.ok(check < run, 'the check must come before initialization starts');
    assert.ok(handler.indexOf('if (isInitializing) {') < check, 'and the busy guard stays first');
});
