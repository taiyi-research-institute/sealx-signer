#!/usr/bin/env node
// One-command package release (tag-triggered, npm-token only).
//
// Flow:
//   1. `changeset version` — applies the pending changesets, bumping each affected
//      package's version and deleting the consumed .changeset/*.md files.
//   2. `pnpm install --lockfile-only` — keep pnpm-lock.yaml in sync with the bumps.
//   3. Bump the umbrella (root package.json) version so the `packages-v*` tag is unique.
//   4. Commit the bump, create the tag, push with --follow-tags. Pushing the tag
//      triggers .github/workflows/release-packages.yml, which builds the workspace and
//      runs `pnpm publish -r` (which skips every package whose version is already on
//      the registry — so only the just-bumped packages publish).
//
// Publishing is tag-triggered on purpose: it never creates a pull request, so the org's
// "Actions may not create PRs" policy is irrelevant and only the npm token is needed.
//
// Usage:
//   pnpm run release:packages
import { execSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT_PKG = path.join(ROOT, 'package.json');
const WORKSPACE_PKGS = ['sealx-core', 'sealx-message', 'sealx-sdk'];

const run = (cmd, opts = {}) =>
  execSync(cmd, { cwd: ROOT, stdio: opts.capture ? 'pipe' : 'inherit', encoding: 'utf8', ...opts });
const out = (cmd) => run(cmd, { capture: true }).trim();

function die(msg) {
  console.error(`\n✖ ${msg}\n`);
  process.exit(1);
}

function main() {
  // Must run inside the repo, on main, clean + current with the remote (so the tag
  // points at the intended commit).
  try { out('git rev-parse --show-toplevel'); } catch { die('not inside a git repository.'); }
  const dirty = out('git status --porcelain');
  if (dirty) die(`working tree is not clean — commit or stash first:\n${dirty}`);
  const branch = out('git rev-parse --abbrev-ref HEAD');
  if (branch !== 'main') die(`must release from 'main' (currently '${branch}').`);
  out('git fetch origin main');
  const behind = out('git rev-list --count HEAD..origin/main');
  if (behind !== '0') die(`local main is ${behind} commit(s) behind origin/main — pull first.`);

  // 1. Apply pending changesets (bumps the affected package versions + deletes the
  //    consumed changeset files).
  console.log('\n→ changeset version');
  run('pnpm exec changeset version');

  // Abort early if nothing was actually bumped (no pending changesets) — otherwise we'd
  // tag + trigger CI for a release that publishes nothing.
  const changedPkgJson = out('git status --porcelain -- packages');
  if (!changedPkgJson) die('no package versions changed — nothing to release (add a changeset first).');

  const versions = WORKSPACE_PKGS.map(
    (d) => `${d}@${JSON.parse(fs.readFileSync(path.join(ROOT, 'packages', d, 'package.json'), 'utf8')).version}`,
  );
  console.log(`  ${versions.join('  ')}`);

  // 2. Keep the lockfile in sync with the bumped versions.
  console.log('\n→ pnpm install --lockfile-only');
  run('pnpm install --lockfile-only');

  // 3. Bump the umbrella version (monotonic patch counter) for a unique tag.
  const rootPkg = JSON.parse(fs.readFileSync(ROOT_PKG, 'utf8'));
  const [maj, min, pat] = rootPkg.version.split('.').map(Number);
  const umbrella = `${maj}.${min}.${pat + 1}`;
  rootPkg.version = umbrella;
  fs.writeFileSync(ROOT_PKG, `${JSON.stringify(rootPkg, null, 4)}\n`);
  const tag = `packages-v${umbrella}`;

  try { out(`git rev-parse --verify --quiet refs/tags/${tag}`); die(`tag ${tag} already exists.`); } catch { /* ok */ }

  // 4. Commit + tag + push.
  console.log(`\n→ release ${tag}`);
  run('git add -A');
  run(`git commit -m "release(packages): v${umbrella}"`);
  run(`git tag -a ${tag} -m "Release packages v${umbrella}"`);
  console.log(`\nPushing main + tag ${tag} to origin…`);
  run('git push --follow-tags origin main');

  console.log(`\n✔ Released ${tag}: ${versions.join(', ')}.`);
  console.log('  CI (.github/workflows/release-packages.yml) now publishes the bumped packages to npm.');
  console.log('  Watch it: gh run list --workflow release-packages.yml --limit 3');
}

main();
