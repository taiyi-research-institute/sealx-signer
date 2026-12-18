import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The extension consumes the sealx-* SDK packages and must resolve the LOCAL workspace copy, not a
// published copy — three separate mechanisms do that today, and each can silently regress:
//
//   1. `extension/package-lock.json` records them as `link: true` to `../packages/*`, which is what
//      makes `npm ci` lay down a node_modules symlink to the workspace package (so a bare
//      `import ... from 'sealx-message'`, e.g. in the unit-test runner, loads the local build).
//   2. `vite-config/base.ts` aliases the names to `../../packages/*/src`, so the *bundle* uses live
//      source rather than the package's built dist.
//   3. `extension/tsconfig.app.json` maps the names to `src` for editor/typecheck resolution.
//
// None of these lives in `extension/package.json` (which still declares plain `^1.0.x` semver, and
// CANNOT declare `workspace:*` — npm rejects that protocol), so nothing else stops a plain
// `npm install` from quietly replacing a local link with a registry copy. That is what this pins.
//
// If these assertions fail, a change has altered how the extension resolves its SDK dependency.
// Do NOT just update the expected values — decide whether local resolution survived, the way the
// package-lock links are meant to be preserved (which is why a routine `npm install` in extension/
// must be followed by a lock check). See `docs/plans/` and the branch that stopped committing dist.

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const readJson = (p) => JSON.parse(read(p));

const LINKED = [
    { name: 'sealx-core', target: '../packages/sealx-core' },
    { name: 'sealx-message', target: '../packages/sealx-message' },
];

test('the lockfile links the sealx-* packages to the local workspace, not a registry copy', () => {
    const lock = readJson('../package-lock.json');
    for (const { name, target } of LINKED) {
        const entry = lock.packages[`node_modules/${name}`];
        assert.ok(entry, `${name} is missing from package-lock.json`);
        assert.equal(entry.link, true, `${name} must be a link, not a resolved tarball — a plain ` +
            '`npm install` may have rewritten it to a registry copy; restore the link or make the ' +
            'workspace link explicit');
        assert.equal(entry.resolved, target, `${name} must link to the workspace package ${target}`);
        // The linked target must itself be described, so the link is not dangling.
        assert.ok(lock.packages[target], `the lockfile must also describe ${target}`);
    }
});

test('the linked packages still exist as workspace dirs', () => {
    for (const { name, target } of LINKED) {
        const pkg = readJson(`../../packages/${name}/package.json`);
        assert.equal(pkg.name, name);
        // Their entrypoints point at the built dist, which is why the CI pre-build step is required
        // before the unit tests (dist is no longer committed).
        assert.match(pkg.main ?? '', /dist\//, `${name} main must point at dist/`);
    }
});

test('the bundler resolves the same names to live src, not the built dist', () => {
    const base = read('../vite-config/base.ts');
    for (const { name } of LINKED) {
        const alias = new RegExp(`'${name}':\\s*path\\.resolve\\(__dirname,\\s*'../../packages/${name}/src'\\)`);
        assert.match(base, alias, `vite alias for ${name} -> ../../packages/${name}/src is required so ` +
            'the bundle uses live source; without it the build would follow the node_modules link to dist');
    }
});

test('the typechecker resolves the same names to src', () => {
    // tsconfig.app.json is JSONC (comments), so match the raw text rather than JSON.parse.
    const tsconfig = read('../tsconfig.app.json');
    for (const { name } of LINKED) {
        const mapping = new RegExp(`"${name}"\\s*:\\s*\\["\\.\\./packages/${name}/src"\\]`);
        assert.match(tsconfig, mapping, `tsconfig.app.json must map ${name} -> ../packages/${name}/src`);
    }
});

test('the extension still declares the dependency, so the link is intentional', () => {
    const manifest = readJson('../package.json');
    const deps = { ...(manifest.dependencies ?? {}), ...(manifest.devDependencies ?? {}) };
    for (const { name } of LINKED) {
        assert.ok(deps[name], `extension/package.json must declare ${name} as a dependency`);
        // Deliberately NOT workspace:* — npm cannot express that protocol. The version here is a
        // publish-compatible range; local resolution is carried by the lock link above.
        assert.doesNotMatch(deps[name], /workspace:/, `${name} cannot use the workspace protocol in ` +
            'this npm-managed package; keep the link in the lockfile instead');
    }
});

test('the packages depend on each other via the workspace protocol (for publish rewriting)', () => {
    // The reverse direction — how the packages depend on *each other*. `workspace:^` is what lets a
    // local build use local code while `pnpm publish` rewrites it to the real `^x.y.z` at pack time.
    const message = readJson('../../packages/sealx-message/package.json');
    assert.match(message.dependencies['sealx-core'] ?? '', /^workspace:/,
        'sealx-message must depend on sealx-core via workspace:^ so publish rewrites the range');
    const sdk = readJson('../../packages/sealx-sdk/package.json');
    for (const dep of ['sealx-core', 'sealx-message']) {
        assert.match(sdk.dependencies[dep] ?? '', /^workspace:/,
            `sealx-sdk must depend on ${dep} via workspace:^`);
    }
});
