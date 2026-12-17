#!/usr/bin/env node
// Build a self-contained browser bundle of the SealX SDK for the static test page.
//
// Why this exists: the published `sealx-sdk` dist is `preserveModules` with EXTERNAL deps
// (ethers, crypto-js, lodash, rxjs, @noble/hashes, webextension-polyfill) — it is meant to
// be resolved by a bundler. A plain static page has none, so we bundle the SDK *from source*
// (package sources, so the page always matches the working tree) into ONE IIFE that exposes
// every export on `window.SealX`.
//
// Run: node test/page/build-sdk.mjs   (or: npm run build:page-sdk)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const ENTRY = path.join(ROOT, 'packages/sealx-sdk/src/index.ts');
const OUT = path.join(HERE, 'sealx-sdk.js');

// There is no root-level esbuild. The extension's is the canonical one, and node resolution
// from packages/sealx-sdk/src finds the SDK's own deps in packages/sealx-sdk/node_modules.
function resolveEsbuild() {
  const candidates = [
    path.join(ROOT, 'extension/node_modules/.bin/esbuild'),
    path.join(ROOT, 'packages/sealx-sdk/node_modules/.bin/esbuild'),
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return 'esbuild'; // fall back to PATH
}

const res = spawnSync(
  resolveEsbuild(),
  [
    ENTRY,
    '--bundle',
    '--format=iife',
    '--global-name=SealX',
    '--platform=browser',
    '--target=es2020',
    `--outfile=${OUT}`,
    '--log-level=warning',
  ],
    { stdio: 'inherit' },
);

if (res.error) {
  console.error('✖ esbuild not found:', res.error.message);
  console.error('  Install extension deps first: cd extension && npm ci');
  process.exit(2);
}
if (res.status !== 0) process.exit(res.status ?? 1);

const kb = (fs.statSync(OUT).size / 1024).toFixed(0);
console.log(`✔ built ${path.relative(ROOT, OUT)} (${kb} kB) — global: window.SealX`);
