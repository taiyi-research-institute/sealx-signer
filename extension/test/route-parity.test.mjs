import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Routes are declared in FOUR places and nothing enforces they agree (panel-manager.ts even
// comments "keep it consistent with React Router"). A route missing from panel-manager can never
// be opened by the background; a route missing from layout gets a wrong title; one missing from
// Routes.tsx 404s. This test makes an out-of-sync set fail CI.

const ROUTES = readFileSync(
    new URL('../src/entries/popup/Routes.tsx', import.meta.url),
    'utf8',
);
const PANEL = readFileSync(
    new URL('../src/entries/background/panel-manager.ts', import.meta.url),
    'utf8',
);
const LAYOUT = readFileSync(
    new URL('../src/entries/popup/components/layout/index.tsx', import.meta.url),
    'utf8',
);

/** All routable paths declared in the router (top-level + children), without leading slashes. */
const routerPaths = () => {
    const block = ROUTES.slice(ROUTES.indexOf('const ROUTE_DATA'), ROUTES.indexOf('function Rerouter'));
    const raw = [...block.matchAll(/path:\s*'\/?([a-z0-9-]*)'/g)].map(m => m[1]);
    // index:true on the Layout '/' is the home route; panel lists it as ''.
    return new Set(raw);
};

const panelAllowed = () => {
    const block = PANEL.slice(PANEL.indexOf('const ALLOWED_ROUTES'), PANEL.indexOf('] as const'));
    return new Set([...block.matchAll(/'([a-z0-9-]*)'/g)].map(m => m[1]));
};

const layoutTitles = () => {
    const block = LAYOUT.slice(LAYOUT.indexOf('const pageTitles'), LAYOUT.indexOf('};'));
    return [...block.matchAll(/'\/([a-z0-9-]+)'/g)].map(m => m[1]);
};

test('every router path is in panel-manager ALLOWED_ROUTES', () => {
    const allowed = panelAllowed();
    for (const route of routerPaths()) {
        assert.ok(allowed.has(route), `'${route || '/'}' is routed but not openable by the background (panel-manager.ALLOWED_ROUTES)`);
    }
});

test('every panel route exists in the router', () => {
    const routes = routerPaths();
    for (const route of panelAllowed()) {
        assert.ok(routes.has(route), `panel-manager lists '${route || '/'}' which the router does not define`);
    }
});

test('security-upgrade is wired in all required places', () => {
    assert.ok(routerPaths().has('security-upgrade'), 'Routes.tsx');
    assert.ok(panelAllowed().has('security-upgrade'), 'panel-manager.ts');
    assert.ok(layoutTitles().includes('security-upgrade'), 'layout/index.tsx');
    assert.match(ROUTES, /import \{ SecurityUpgrade \} from '\.\/components\/security-upgrade'/);
});

test('login no longer silently migrates the pepper (upgrade must be prompted)', () => {
    const LOGIN = readFileSync(
        new URL('../src/entries/popup/components/login/index.tsx', import.meta.url),
        'utf8',
    );
    assert.doesNotMatch(
        LOGIN,
        /await migrateSessionKey\(/,
        'silent migration at login bypasses the user prompt (the /security-upgrade screen owns this)',
    );
});
