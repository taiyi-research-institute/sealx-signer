#!/usr/bin/env node
// One-command Chrome extension release (方案 A).
//
// Bumps extension/package.json's version (patch/minor/major), commits the bump,
// creates an `extension-v<version>` git tag, and pushes with --follow-tags. Pushing
// the tag triggers .github/workflows/release-extension.yml, which builds the
// extension and uploads+publishes it to the Chrome Web Store.
//
// The version in extension/package.json is what vite writes into the built
// manifest.json (extension/vite-config/base.ts), so bumping + tagging here keeps
// the package version, the tag, and the Chrome Web Store version all in sync.
//
// Usage:
//   pnpm run release:extension            # prompts patch/minor/major
//   pnpm run release:extension -- minor    # non-interactive
import { execSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT_PKG = path.join(ROOT, 'extension', 'package.json');

const run = (cmd, opts = {}) =>
  execSync(cmd, { cwd: ROOT, stdio: opts.capture ? 'pipe' : 'inherit', encoding: 'utf8', ...opts });
const out = (cmd) => run(cmd, { capture: true }).trim();

function die(msg) {
  console.error(`\n✖ ${msg}\n`);
  process.exit(1);
}

function bump(version, kind) {
  const [maj, min, pat] = version.split('.').map(Number);
  if (kind === 'major') return `${maj + 1}.0.0`;
  if (kind === 'minor') return `${maj}.${min + 1}.0`;
  if (kind === 'patch') return `${maj}.${min}.${pat + 1}`;
  die(`unknown bump kind: ${kind}`);
}

async function main() {
  // Must run inside the repo.
  try { out('git rev-parse --show-toplevel'); } catch { die('not inside a git repository.'); }

  // Preflight: clean working tree (allow this script's own untracked files is moot
  // — it doesn't create any) and on the configured release branch.
  const dirty = out('git status --porcelain');
  if (dirty) die(`working tree is not clean — commit or stash first:\n${dirty}`);
  const branch = out('git rev-parse --abbrev-ref HEAD');
  if (branch !== 'main') die(`must release from 'main' (currently '${branch}').`);

  // Be current with the remote so the tag points at the intended commit.
  out('git fetch origin main');
  const behind = out('git rev-list --count HEAD..origin/main');
  if (behind !== '0') die(`local main is ${behind} commit(s) behind origin/main — pull first.`);

  const pkg = JSON.parse(fs.readFileSync(EXT_PKG, 'utf8'));
  const current = pkg.version;

  // Pick the bump (arg or interactive prompt).
  let kind = process.argv[2];
  if (!['patch', 'minor', 'major'].includes(kind)) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    console.log(`Current extension version: ${current}`);
    kind = (await rl.question('Bump which? (patch/minor/major): ')).trim();
    await rl.close();
    if (!['patch', 'minor', 'major'].includes(kind)) die(`invalid choice: '${kind}'.`);
  }

  const next = bump(current, kind);
  const tag = `extension-v${next}`;

  // Guard against an existing tag.
  try { out(`git rev-parse --verify --quiet refs/tags/${tag}`); die(`tag ${tag} already exists.`); } catch { /* ok */ }

  console.log(`\n→ ${current} → ${next}  (tag ${tag})\n`);

  // Bump package.json ONLY. --no-package-lock matters: npm otherwise rewrites
  // extension/package-lock.json too, and since we commit just package.json below, the release
  // would leave the working tree dirty behind it (verified by running it).
  run(`npm version ${kind} --no-git-tag-version --no-package-lock --prefix extension`);

  // Commit + tag + push.
  run('git add extension/package.json');
  run(`git commit -m "release(extension): v${next}"`);
  run(`git tag -a ${tag} -m "Release extension v${next}"`);
  console.log(`\nPushing main + tag ${tag} to origin…`);
  run('git push --follow-tags origin main');

  console.log(`\n✔ Released ${tag}. CI (.github/workflows/release-extension.yml) now builds and uploads to the Chrome Web Store.`);
  console.log('  Watch it: gh run list --workflow release-extension.yml --limit 3');
}

main().catch((e) => { console.error(e); process.exit(1); });
