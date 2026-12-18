#!/usr/bin/env node
// Push local CI credentials into GitHub Actions secrets — safely.
//
// Reads a local, git-ignored env file and runs `gh secret set <NAME>` for each known
// credential. The VALUE is piped on the child's STDIN, never passed on the command line:
// it therefore never lands in argv, `ps`, shell history, or an audit log. Nothing is
// printed but the secret NAME and its length.
//
// Why a file (not `gh secret set --body`): rotating a token then means editing `.env`
// and re-running the script, instead of pasting a live token into a shell command (which
// leaks it into history) or into a chat. `.env` is git-ignored; the values never reach git.
//
// Env files read (first wins; use --env=path to override):
//   .env                          (root; copy .env.example -> .env and fill it in)
//   scripts/.cws-credentials.env  (written by setup-cws-oauth.mjs)
//
// Usage:
//   npm run secrets:set                       # set everything present, in the repo's GH remote
//   node scripts/set-github-secrets.mjs --dry-run
//   node scripts/set-github-secrets.mjs --env=path/to/.env
//   node scripts/set-github-secrets.mjs --only=SEALX_SIGNER_NPM_TOKEN
//
// After setting a ROTATED token, update its expiry in scripts/ci-tokens.json.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

// Known CI credentials this repo's workflows consume. Keep in sync with ci-tokens.json and
// the `${{ secrets.* }}` references in .github/workflows.
const KNOWN_SECRETS = {
  SEALX_SIGNER_NPM_TOKEN: 'npm publish token (release-packages.yml)',
  CHROME_EXTENSION_ID: 'Chrome extension id (release-extension.yml)',
  CHROME_CLIENT_ID: 'Google OAuth client id (release-extension.yml)',
  CHROME_CLIENT_SECRET: 'Google OAuth client secret (release-extension.yml)',
  CHROME_REFRESH_TOKEN: 'Google OAuth refresh token (release-extension.yml)',
};

const arg = (name) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : undefined;
};
const DRY_RUN = process.argv.includes('--dry-run');
const ONLY = arg('only');

/** Minimal dotenv parse: KEY=VALUE, `export ` prefix, # comments, optional quotes. No expansion. */
function parseEnvFile(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    let key = line.slice(0, eq).trim();
    if (key.startsWith('export ')) key = key.slice(7).trim();
    if (!key) continue;
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

const explicit = arg('env');
const candidates = explicit
  ? [path.resolve(ROOT, explicit)]
  : [path.join(ROOT, '.env'), path.join(ROOT, 'scripts/.cws-credentials.env')];

const env = {};
const sourcesUsed = [];
for (const file of candidates) {
  if (!fs.existsSync(file)) continue;
  const parsed = parseEnvFile(fs.readFileSync(file, 'utf8'));
  for (const [k, v] of Object.entries(parsed)) {
    if (!(k in env)) env[k] = v; // first file wins
  }
  sourcesUsed.push(path.relative(ROOT, file));
}

if (sourcesUsed.length === 0) {
  console.error('✖ No env file found. Copy the template and fill it in:');
  console.error('    cp .env.example .env   # then edit .env (it is git-ignored)');
  process.exit(2);
}
console.log(`▶ Reading ${sourcesUsed.join(', ')}`);

// Preflight: gh present + authenticated (secret-write needs `repo`/`workflow` scope).
const ghCheck = spawnSync('gh', ['auth', 'status'], { encoding: 'utf8' });
if (ghCheck.error || ghCheck.status !== 0) {
  console.error('✖ `gh` CLI is not available or not authenticated. Run `gh auth login` first.');
  if (ghCheck.stderr) console.error(ghCheck.stderr.trim());
  process.exit(2);
}

const names = Object.keys(KNOWN_SECRETS).filter((n) => !ONLY || n === ONLY);
let set = 0;
let missing = 0;
const failures = [];

for (const name of names) {
  const value = env[name];
  if (value === undefined) {
    console.log(`• ${name}: not in env — skipped (${KNOWN_SECRETS[name]})`);
    missing++;
    continue;
  }
  if (value === '') {
    console.log(`• ${name}: empty in env — skipped`);
    missing++;
    continue;
  }
  if (DRY_RUN) {
    console.log(`• ${name}: would set (${value.length} chars) — ${KNOWN_SECRETS[name]}`);
    continue;
  }
  // Value goes on STDIN: `gh secret set` reads the body from stdin when --body is omitted.
  const res = spawnSync('gh', ['secret', 'set', name], { input: value, encoding: 'utf8' });
  if (res.error || res.status !== 0) {
    failures.push(name);
    console.error(`✖ ${name}: failed — ${(res.stderr ?? res.error?.message ?? '').trim()}`);
    continue;
  }
  set++;
  console.log(`✔ ${name}: set (${value.length} chars) — ${KNOWN_SECRETS[name]}`);
}

console.log(
  `\n${DRY_RUN ? 'dry-run:' : 'done:'} ${set} ${set === 1 ? 'secret' : 'secrets'} ` +
    `${DRY_RUN ? 'would be ' : ''}set, ${missing} skipped.`,
);
if (failures.length) {
  console.error(`✖ failed: ${failures.join(', ')}`);
  process.exit(1);
}
if (!DRY_RUN && set > 0) {
  console.log('  If you rotated a token, update its expiry date in scripts/ci-tokens.json.');
}
