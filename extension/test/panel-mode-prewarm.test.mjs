import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The login Password flickers (input box ↔ "Click to enter PIN") because clickToType is derived from
// isSidePanel && windowState, and BOTH are only known after async chrome.* probes. If the hooks start
// at 'unknown', the first paint computes clickToType=false (renders the input), then the resolved
// paint flips it (renders the button). The fix is to prewarm the popup type + window state in main.tsx
// BEFORE the panel mounts, and seed the hooks synchronously from that cache. These guards pin both
// halves — a future reversion to a hardcoded 'unknown' initial state would silently bring the flicker
// back, and there is no cheap way to unit-test a React first-paint.

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const POPUP_HOOK = read('../src/hooks/usePopupType.ts');
const MODE_HOOK = read('../src/entries/popup/utils/pinInputMode.ts');
const MAIN = read('../src/entries/popup/main.tsx');

test('usePopupType seeds its initial state from the prewarm cache, not hardcoded unknown', () => {
    assert.match(
        POPUP_HOOK,
        /useState<PopupType>\(\(\)\s*=>\s*cachedPopupType\s*\?\?\s*'unknown'\)/,
        'popupType must seed synchronously from cachedPopupType',
    );
    assert.match(POPUP_HOOK, /export async function prewarmPopupType/);
});

test('usePinInputMode seeds windowState from the prewarm cache, not hardcoded unknown', () => {
    assert.match(
        MODE_HOOK,
        /useState<ChromeWindowState>\(\(\)\s*=>\s*cachedWindowState\s*\?\?\s*'unknown'\)/,
        'windowState must seed synchronously from cachedWindowState',
    );
    assert.match(MODE_HOOK, /export async function prewarmPanelMode/);
});

test('main.tsx prewarms the panel mode before App (the router) is imported', () => {
    assert.match(MAIN, /prewarmPanelMode\(\)/, 'main must call prewarmPanelMode()');
    const prewarmIdx = MAIN.indexOf('prewarmPanelMode()');
    const importIdx = MAIN.indexOf("import('./App.tsx')");
    assert.ok(prewarmIdx > -1 && importIdx > prewarmIdx, 'prewarm must run before the App import');
});
