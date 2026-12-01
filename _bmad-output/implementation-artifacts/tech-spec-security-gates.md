---
title: 'Security gates: secret scanning, dependency & code audit'
slug: 'security-gates'
created: '2026-12-01'
status: 'implementation-complete'
stepsCompleted: [1, 2, 3]
tech_stack: ['bash', 'gitleaks', 'semgrep', 'github-actions', 'npm']
files_to_modify: [
  '.gitleaks.toml', '.semgrep.yml',
  '.githooks/pre-commit', '.githooks/pre-push',
  'scripts/security/lib.sh', 'scripts/security/audit-deps.sh',
  'scripts/security/audit-code.sh', 'scripts/security/install-hooks.sh',
  '.github/workflows/security.yml', 'package.json', '.gitignore', 'SECURITY.md',
  'extension/package.json', 'extension/package-lock.json',
]
code_patterns: ['git core.hooksPath', 'gitleaks --staged/--log-opts', 'semgrep --severity ERROR --error', 'npm audit --audit-level=high --omit=dev']
test_patterns: ['local hook dry-runs; npm ci in scratch dir']
---

# Tech-Spec: Security gates

**Created:** 2026-12-01

## Overview

Add blocking vulnerability-detection and code-audit gates to `git push` (and a
server-side CI mirror), plus gitleaks secret scanning, so insecure or
secret-leaking changes cannot be committed/merged.

## What was added

- **Secret scan** — `.gitleaks.toml` (strict, allowlist of verified non-secrets
  only) + `.githooks/pre-commit` (staged) + `.githooks/pre-push` (pushed range) +
  CI full-history scan.
- **Dependency audit** — `scripts/security/audit-deps.sh` blocks HIGH/CRITICAL in
  extension production deps (`npm audit` against the now-committed lockfile).
- **Code audit** — `.semgrep.yml` + `scripts/security/audit-code.sh`; blocks ERROR
  severity (eval, wildcard postMessage, XSS sinks), WARNING is advisory.
- **Hooks install** — `.githooks/` versioned + `core.hooksPath` via
  `scripts/security/install-hooks.sh` (wired into `package.json` `prepare`).
- **CI** — `.github/workflows/security.yml` (gitleaks + npm audit + semgrep).
- **Dep bumps** to clear the 4 pre-existing HIGH advisories: `ethers ^6.17.0`,
  `lodash ^4.18.1`, `react-router-dom ^7.18.7`; `extension/package-lock.json`
  is now committed for deterministic audits.

## In-scope fixes discovered by the code audit

- **`GlobalContextProvider.tsx` / `sandbox/App.tsx`** — the sandbox page is a
  manifest `sandbox.pages` document on an **opaque origin** (`event.origin === "null"`),
  so origin cannot authenticate that channel and `targetOrigin` must be `'*'`
  (point-to-point to our own `contentWindow`). Reverted to `'*'` + authenticate by
  `event.source` identity; also fixed the sandbox's malformed
  `{ targetOrigin }` reply (now `postMessage(payload, '*')` via `event.source`).
  The dapp↔extension signing channel (`sealx-message`) was untouched.

## Hardening shipped (Step A — wallet KDF)

- `PrivateKeyStoreRecord.kdfVersion`; `encodePrivateKey` writes **v2 (PBKDF2 600k)**;
  `decodeEncryptedPrivateKey` dispatches per version (v1 = `sealx-core` 100k, always decodable).
- `getPrivateKey` auto-migrates v1→v2 on unlock (verify-before-persist, atomic, best-effort).
- `publish.yml` builds with `SEALX_REQUIRE_SECRETS=1` + secret env so `LEGACY_*`
  literals never ship; see [`docs/wallet-kdf-migration.md`](../../docs/wallet-kdf-migration.md).
- Verified: legacy record from real `sealx-core` unlocks with the **same PIN** before
  and after migration; wrong PIN rejected; PIN-reset flow intact. Now an in-repo
  test (`extension/test/kdf-migration.test.mjs`, `npm test`) wired into CI.

## Removed (dead secret-bearing code)

- Deleted `deriveHMACKeyFromPIN` / `signMessageWithPIN` / `verifyMessageWithPIN`
  (no callers anywhere) and the `VITE_PBKDF2_SALT` / `LEGACY_PBKDF2_SALT` they used.
  This eliminates the second leaked secret from the working tree, dependencies, and
  build output; the strict build guard now only requires `VITE_SEALX_KEY`.

## Backlog (advisory — NOT blocking, tracked here)

1. **Rotate `SEALX_KEY` (Step B)** — deferred by decision (2026-12-01): rotation
   changes record `id`s and invalidates previously-exported encrypted key bundles.
   Needs id-migration-on-unlock + export-bundle expiry/forced-reimport. The leaked
   value is mitigated in production (not shipped) but still valid; not a silent risk
   if `LEGACY_PBKDF2_SALT` (HMAC) is unused. Full-history gitleaks stays RED by design.
2. **Migrate legacy MD5 key derivation** (`core/utils/helper.ts:124`, WARNING).
   Only hit on `pkKdf !== 'sha256-v1'` sessions; new records already use
   SHA-256. Plan a one-time migration of legacy records, then delete the MD5 path.
3. **Moderate dependency advisories** — `moment` (path traversal via locale),
   `dompurify` (several IN_PLACE/config hardening CVEs). Both are *patched
   upstream*; bump when compatible (`momentjs` look-alike package should be
   removed — it's a typo-squat of `moment`).
