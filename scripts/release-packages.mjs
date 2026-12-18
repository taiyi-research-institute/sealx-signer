#!/usr/bin/env node
// Tag-triggered package release with EXPLICIT package selection.
//
// One command bumps the package(s) you name and releases them:
//
//   pnpm run release:packages -- sealx-sdk                 # patch-bump sealx-sdk -> commit -> tag -> push
//   pnpm run release:packages -- sealx-sdk minor           # minor bump instead of patch
//   pnpm run release:packages -- sealx-core sealx-sdk      # two packages in one release
//   pnpm run release:packages -- all                       # every package (patch)
//   pnpm run release:packages -- all minor                  # every package (minor)
//   pnpm run release:packages -- sealx-sdk --bump=major     # explicit flag form
//   pnpm run release:packages -- all --dry-run             # preview versions only; no writes/push
//
// Only the named packages' versions are bumped (in packages/<name>/package.json).
// Pushing the `packages-v<umbrella>` tag triggers .github/workflows/release-packages.yml,
// which runs `pnpm publish -r` — that publishes ONLY the packages whose version is not yet
// on the registry, i.e. exactly the ones bumped here. No PR, no PAT, npm token only.
//
// The umbrella version in the root package.json is a monotonic counter that makes each
// `packages-v*` tag unique; it is never published.
//
// Dependency ranges: internal deps use pnpm's `workspace:^`, so a dependent's published
// manifest gets `^<current version>` of its dep rewritten at pack time — no manual range
// edits are needed when core/message bump.
import { execSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT_PKG = path.join(ROOT, 'package.json');
const PKGS_DIR = path.join(ROOT, 'packages');
const CHANGESET_DIR = path.join(ROOT, '.changeset');
const WORKSPACE_PKGS = ['sealx-core', 'sealx-message', 'sealx-sdk'];
const BUMP_KINDS = ['patch', 'minor', 'major'];

const run = (cmd, opts = {}) =>
  execSync(cmd, { cwd: ROOT, stdio: opts.capture ? 'pipe' : 'inherit', encoding: 'utf8', ...opts });
const out = (cmd) => run(cmd, { capture: true }).trim();

function die(msg) {
  console.error(`\n✖ ${msg}\n`);
  process.exit(1);
}

const USAGE = `Usage: pnpm run release:packages -- <pkg...|all> [patch|minor|major] [--dry-run]

  <pkg...>   one or more of: ${WORKSPACE_PKGS.join(', ')}  (or "all")
  [kind]     patch (default) | minor | major`;

function bump(version, kind) {
  const [maj, min, pat] = version.split('.').map(Number);
  if (kind === 'major') return `${maj + 1}.0.0`;
  if (kind === 'minor') return `${maj}.${min + 1}.0`;
  return `${maj}.${min}.${pat + 1}`;
}

// Read the package names a changeset file targets (its frontmatter keys).
function changesetTargets(content) {
  const fm = content.match(/^---\s*\n([\s\S]*?)\n---/);
  if (!fm) return [];
  const names = [];
  for (const line of fm[1].split('\n')) {
    const m = line.match(/^['"]?([^'":]+)['"]?\s*:/);
    if (m) names.push(m[1].trim());
  }
  return names;
}

function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const bumpFlag = args.find((a) => a.startsWith('--bump='));
  const kind =
    (bumpFlag && bumpFlag.split('=')[1]) ||
    BUMP_KINDS.find((k) => args.includes(k)) ||
    'patch';

  if (!BUMP_KINDS.includes(kind)) die(`unknown bump kind: '${kind}'.\n\n${USAGE}`);

  // Positional targets: drop flags and the kind token.
  let names = args.filter((a) => !a.startsWith('--') && !BUMP_KINDS.includes(a));
  if (names.length === 0) die(`no package specified.\n\n${USAGE}`);
  if (names.includes('all')) names = [...WORKSPACE_PKGS];

  const targets = [...new Set(names)];
  for (const n of targets) {
    if (!WORKSPACE_PKGS.includes(n)) die(`unknown package '${n}'. Known: ${WORKSPACE_PKGS.join(', ')} (or "all").`);
  }

  // Repo preconditions (skipped for --dry-run so it can run anywhere).
  if (!dryRun) {
    try { out('git rev-parse --show-toplevel'); } catch { die('not inside a git repository.'); }
    const dirty = out('git status --porcelain');
    if (dirty) die(`working tree is not clean — commit or stash first:\n${dirty}`);
    const branch = out('git rev-parse --abbrev-ref HEAD');
    if (branch !== 'main') die(`must release from 'main' (currently '${branch}').`);
    out('git fetch origin main');
    const behind = out('git rev-list --count HEAD..origin/main');
    if (behind !== '0') die(`local main is ${behind} commit(s) behind origin/main — pull first.`);
  }

  // Compute the bumps.
  const plan = targets.map((name) => {
    const file = path.join(PKGS_DIR, name, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { name, file, pkg, from: pkg.version, to: bump(pkg.version, kind) };
  });

  console.log(`\n→ bump (${kind}):`);
  for (const p of plan) console.log(`    ${p.name}  ${p.from} → ${p.to}`);

  // Consume changesets fully covered by this release, so they can't double-bump later.
  const released = new Set(targets);
  const consumed = [];
  if (fs.existsSync(CHANGESET_DIR)) {
    for (const f of fs.readdirSync(CHANGESET_DIR)) {
      if (!f.endsWith('.md') || f.toLowerCase() === 'readme.md') continue;
      const full = path.join(CHANGESET_DIR, f);
      const t = changesetTargets(fs.readFileSync(full, 'utf8'));
      if (t.length > 0 && t.every((x) => released.has(x))) consumed.push(full);
    }
  }
  if (consumed.length) {
    console.log(`\n→ consume ${consumed.length} changeset(s) covered by this release:`);
    for (const f of consumed) console.log(`    ${path.relative(ROOT, f)}`);
  }

  // Umbrella version (unique tag only).
  const rootPkg = JSON.parse(fs.readFileSync(ROOT_PKG, 'utf8'));
  const umbrella = bump(rootPkg.version, 'patch');
  const tag = `packages-v${umbrella}`;

  if (dryRun) {
    console.log(`\n(dry-run) tag would be ${tag}; no files written, nothing pushed.`);
    return;
  }

  // Guard against an existing tag / version already on npm-ish (best-effort: tag only).
  try { out(`git rev-parse --verify --quiet refs/tags/${tag}`); die(`tag ${tag} already exists.`); } catch { /* ok */ }

  // Write the new versions.
  for (const p of plan) {
    p.pkg.version = p.to;
    fs.writeFileSync(p.file, `${JSON.stringify(p.pkg, null, 4)}\n`);
  }
  rootPkg.version = umbrella;
  fs.writeFileSync(ROOT_PKG, `${JSON.stringify(rootPkg, null, 4)}\n`);
  for (const f of consumed) fs.rmSync(f);

  // Sync the lockfile to the bumped versions. CI installs with `--frozen-lockfile`, which
  // fails if pnpm-lock.yaml disagrees with the manifests — so this MUST run before committing.
  console.log('\n→ pnpm install --lockfile-only');
  run('pnpm install --lockfile-only');

  // Record WHICH packages this tag releases. CI reads this file and publishes ONLY these
  // (via `pnpm --filter <pkg> publish`), so a release of `sealx-core` never sweeps an
  // unrelated unpublished version (e.g. a backlogged sealx-sdk) into npm. Removing the
  // file in a later commit falls CI back to publishing every version not yet on the registry.
  const latestJson = path.join(ROOT, 'packages-v-latest.json');
  fs.writeFileSync(
    latestJson,
    `${JSON.stringify({ tag, packages: plan.map((p) => p.name), released: plan.map((p) => `${p.name}@${p.to}`) }, null, 2)}\n`,
  );

  // Commit + tag + push.
  console.log(`\n→ release ${tag}`);
  const summary = plan.map((p) => `${p.name}@${p.to}`).join(', ');
  run('git add -A');
  run(`git commit -m "release(packages): ${summary}"`);
  run(`git tag -a ${tag} -m "Release ${summary}"`);
  console.log(`\nPushing main + tag ${tag} to origin…`);
  run('git push --follow-tags origin main');

  console.log(`\n✔ Released ${summary} (tag ${tag}).`);
  console.log(`  CI (.github/workflows/release-packages.yml) will publish ONLY: ${plan.map((p) => p.name).join(', ')}`);
  console.log('  Watch it: gh run list --workflow release-packages.yml --limit 3');
}

main();
