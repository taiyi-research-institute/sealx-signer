#!/usr/bin/env node
// Token-expiry guard. Reads scripts/ci-tokens.json and reports any CI token that is
// expired, close to expiry, or missing a recorded expiry date.
//
// Runs in two places:
//   * as an inline preflight in the release workflows (fail fast before a publish that
//     would otherwise die with a cryptic auth error), and
//   * as the scheduled .github/workflows/token-expiry.yml job (the "don't forget" reminder).
//
// Usage:
//   node scripts/check-token-expiry.mjs [--warn-days=N] [--quiet]
//
// Exit code:
//   1  an entry is EXPIRED (expiresOn is in the past)
//   0  otherwise — near-expiry and unrecorded dates are warnings, not failures, so a
//      otherwise-ready release is never blocked just because a date is due.
//
// On GitHub Actions it emits ::warning / ::error annotations; elsewhere it prints plain text.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REGISTRY = path.join(HERE, 'ci-tokens.json');

const arg = (name, dflt) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : dflt;
};
const WARN_DAYS = Number.parseInt(arg('warn-days', '30'), 10);
const QUIET = process.argv.includes('--quiet');
const ON_ACTIONS = Boolean(process.env.GITHUB_ACTIONS);

const annotate = (level, message) => {
  if (ON_ACTIONS) console.log(`::${level}::${message}`);
  else if (!QUIET) console.log(`${level === 'error' ? '✖' : level === 'warning' ? '⚠' : '•'} ${message}`);
};

const DAY_MS = 86_400_000;
// MIDNIGHT local: compare date-to-date, so "expires today" is 0 days left, not 1.
const todayMidnight = () => {
  const n = new Date();
  return new Date(n.getFullYear(), n.getMonth(), n.getDate());
};
const daysUntil = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return NaN;
  const target = new Date(y, m - 1, d);
  return Math.round((target - todayMidnight()) / DAY_MS);
};

if (!fs.existsSync(REGISTRY)) {
  annotate('error', `Token registry not found at ${path.relative(process.cwd(), REGISTRY)}`);
  process.exit(1);
}
const registry = JSON.parse(fs.readFileSync(REGISTRY, 'utf8'));
const tokens = registry.tokens ?? [];

let failed = false;
let warned = 0;

for (const t of tokens) {
  const name = t.name ?? '(unnamed)';
  const where = t.usedBy ? ` (${t.usedBy})` : '';
  const exp = t.expiresOn;

  if (exp === 'none') {
    annotate('notice', `${name}${where}: no fixed expiry.`);
    continue;
  }
  if (exp == null) {
    warned++;
    annotate('warning', `${name}${where}: no expiry date recorded — add "expiresOn" to scripts/ci-tokens.json.`);
    continue;
  }
  const left = daysUntil(String(exp));
  if (!Number.isFinite(left)) {
    warned++;
    annotate('warning', `${name}${where}: unparseable expiresOn "${exp}" — use YYYY-MM-DD or "none".`);
    continue;
  }
  if (left < 0) {
    failed = true;
    annotate('error', `${name}${where}: EXPIRED ${-left} day(s) ago (${exp}). Rotate it and update scripts/ci-tokens.json.`);
  } else if (left <= WARN_DAYS) {
    warned++;
    annotate('warning', `${name}${where}: expires in ${left} day(s) (${exp}). Rotate before then.`);
  } else {
    annotate('notice', `${name}${where}: ok (expires ${exp}, ${left} days left).`);
  }
}

if (failed) {
  if (!ON_ACTIONS) console.error('\n✖ One or more CI tokens have expired. See the registry: scripts/ci-tokens.json');
  process.exit(1);
}
if (!QUIET) {
  console.log(
    ON_ACTIONS
      ? `✔ token expiry check: no token expired (${warned} warning(s) — see annotations above).`
      : `✔ token expiry check: no token expired${warned ? ` (${warned} warning(s))` : ''}.`,
  );
}
