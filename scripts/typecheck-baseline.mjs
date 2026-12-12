#!/usr/bin/env node
// Typecheck baseline ratchet for the SealX extension.
//
// The build is esbuild-based and does NOT typecheck, so TS regressions can ship
// silently. A plain `tsc --noEmit` is not a usable gate here because the repo
// carries ~100 pre-existing errors (mostly mechanical: import-type, unused,
// missing .d.ts for plain-JS modules) spanning extension/src and packages/*.
//
// Instead we commit a BASELINE of the current errors and fail only on NEW ones:
//   - node scripts/typecheck-baseline.mjs            -> gate (exit 1 on regressions)
//   - node scripts/typecheck-baseline.mjs --update    -> (re)write the baseline
//
// Errors are keyed as `<repo-relative-path>|TSxxxx` (line/col dropped so edits
// don't churn the baseline). A file+code appearing more times than the baseline
// counts as a regression. Removing errors is always allowed.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, '..');
const EXT = path.join(ROOT, 'extension');
const TSC = path.join(EXT, 'node_modules', '.bin', 'tsc');
const TSC_ARGS = ['-p', 'tsconfig.app.json', '--noEmit', '--pretty', 'false'];
const BASELINE = path.join(SCRIPT_DIR, 'typecheck-baseline.json');
const UPDATE = process.argv.includes('--update');

if (!fs.existsSync(TSC)) {
  console.error(`✖ tsc not found at ${TSC}. Run 'npm ci' in extension/ first.`);
  process.exit(2);
}

// tsc exits non-zero whenever errors exist; capture output regardless of status.
const res = spawnSync(TSC, TSC_ARGS, { cwd: EXT, encoding: 'utf8' });
const out = `${res.stdout ?? ''}${res.stderr ?? ''}`;

// Lines look like:  src/foo.ts(12,3): error TS1234: message
// or (for packages pulled via tsconfig paths):  ../packages/x/src/y.ts(1,1): error TS...
const RE = /^(.+?)\((\d+),(\d+)\): error (TS\d+):/;
const counts = {};
for (const line of out.split('\n')) {
  const m = line.match(RE);
  if (!m) continue;
  // Resolve against the extension cwd, then key by repo-relative POSIX path.
  const rel = path.relative(ROOT, path.resolve(EXT, m[1])).split(path.sep).join('/');
  const key = `${rel}|${m[4]}`;
  counts[key] = (counts[key] ?? 0) + 1;
}
const total = Object.values(counts).reduce((a, b) => a + b, 0);
const sorted = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));

if (UPDATE) {
  const pkg = JSON.parse(fs.readFileSync(path.join(EXT, 'node_modules', 'typescript', 'package.json'), 'utf8'));
  const baseline = {
    generatedAt: new Date().toISOString(),
    tscVersion: pkg.version,
    tscArgs: TSC_ARGS,
    totalErrors: total,
    counts: sorted,
  };
  fs.writeFileSync(BASELINE, `${JSON.stringify(baseline, null, 2)}\n`);
  console.log(`✔ baseline updated: ${total} errors across ${Object.keys(sorted).length} keys -> ${path.relative(ROOT, BASELINE)}`);
  process.exit(0);
}

if (!fs.existsSync(BASELINE)) {
  console.error(`✖ No baseline at ${path.relative(ROOT, BASELINE)}. Generate it: node scripts/typecheck-baseline.mjs --update`);
  process.exit(2);
}
const base = JSON.parse(fs.readFileSync(BASELINE, 'utf8')).counts ?? {};

const regressions = [];
for (const [key, n] of Object.entries(sorted)) {
  const allowed = base[key] ?? 0;
  if (n > allowed) regressions.push({ key, now: n, allowed });
}

if (regressions.length > 0) {
  console.error('\n✖ Typecheck regressions vs baseline (new errors):');
  for (const r of regressions) {
    console.error(`  + ${r.key}  (now ${r.now}, baseline ${r.allowed})`);
  }
  console.error(
    `\n  Fix these, or — only for an intentional change — regenerate the baseline:\n` +
    `    cd extension && npm run typecheck    (equivalent: node scripts/typecheck-baseline.mjs --update)\n`,
  );
  process.exit(1);
}

const improved = total < (JSON.parse(fs.readFileSync(BASELINE, 'utf8')).totalErrors ?? total);
console.log(
  `✔ Typecheck ratchet OK: ${total} errors, none new vs baseline` +
  (improved ? ' (baseline now has slack — run npm run typecheck to tighten it).' : '.'),
);
process.exit(0);
