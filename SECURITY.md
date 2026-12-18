# Security Gates

This repository enforces three security gates **locally** (git hooks) and
**server-side** (GitHub Actions). A change cannot be pushed or merged if any gate
fails.

| Gate | Tool | Blocks on | Where |
|------|------|-----------|-------|
| Secret scanning | [gitleaks](https://github.com/gitleaks/gitleaks) | any credential in staged changes / pushed commits / full history | pre-commit, pre-push, CI |
| Dependency audit | `npm audit` | HIGH / CRITICAL advisory in extension production deps | pre-push, CI |
| Code audit | [Semgrep](https://semgrep.dev) | ERROR-severity static finding in `extension/src` | pre-push, CI |

WARNING/Moderate findings are **advisory** — surfaced, not blocking. They are
tracked in the backlog (see `_bmad-output/implementation-artifacts/tech-spec-security-gates.md`).

## One-time setup

After cloning, with `npm install`/`pnpm install` at the repo root the `prepare`
script runs automatically and installs the hooks. If not (e.g. hooks weren't
installed, or a fresh clone without deps), run:

```bash
bash scripts/security/install-hooks.sh   # sets core.hooksPath=.githooks
```

Required tools:

- **gitleaks** — `brew install gitleaks` (macOS) or a release binary.
- **semgrep** — `brew install semgrep` / `pipx install semgrep`; or leave it to
  `uv` (the scripts fall back to `uv run --with semgrep`).
- `gitleaks`, `semgrep`, and `uv` availability is detected per-tool; the gate
  **fails closed** if a required tool is missing (it won't silently skip).

## Running the gates locally

```bash
npm run security:secrets   # gitleaks full-history scan
npm run security:deps      # dependency audit (add --all for dev deps)
npm run security:code      # semgrep gate (ERROR); --all prints all severities
npm run security:all       # everything
```

Scripts live in `scripts/security/`. The gitleaks policy (allowlist of verified
non-secrets) is in [`.gitleaks.toml`](./.gitleaks.toml); Semgrep rules are in
[`.semgrep.yml`](./.semgrep.yml).

## What the gates currently flag (known backlog — intentionally not suppressed)

- **`LEGACY_SEALX_KEY`** (`extension/src/core/background/index.ts`) — the historical
  (pre-rotation) pepper. It exists in the git history, so the **full-history CI
  secret scan is RED** until history is rewritten. Strict policy: not allowlisted.
  It is **env-overridable** (`VITE_LEGACY_SEALX_KEY`) with a public fallback: it is
  NOT a true secret (it must ship to migrate old records), so the literal can be kept
  out of the bundle via a deployed secret without risk of locking users out.
- **(Removed)** `LEGACY_PBKDF2_SALT` — it lived only in the dead
  `deriveHMACKeyFromPIN`/`signMessageWithPIN`/`verifyMessageWithPIN` code (no callers),
  which has been deleted. The constant is gone from the working tree, dependencies,
  and build output; it remains only in historical commits.
- **MD5 in `extension/src/core/utils/helper.ts`** — used to derive a decryption key
  for *legacy* `pkKdf` records. Semgrep raises a WARNING (advisory, not blocking).

Today `npm run security:deps` and `npm run security:code` pass; `npm run
security:secrets` fails on `LEGACY_SEALX_KEY` until Step B.

### Mitigations already shipped

- **Production builds no longer ship the literal.** `publish.yml` builds with
  `SEALX_REQUIRE_SECRETS=1` + the `VITE_SEALX_KEY` CI secret, so
  `extension/vite-config/base.ts` fails the build if it is missing and the
  `LEGACY_SEALX_KEY` fallback is stripped from the release bundle. (Local builds
  still fall back to `.env` / source — fine for dev.)
- **Wallet storage hardened transparently.** Records are now encrypted with a
  stronger KDF (PBKDF2 100k → 600k) and legacy records are **auto-upgraded on the
  next unlock** without changing the user's PIN (see
  [`docs/wallet-kdf-migration.md`](./docs/wallet-kdf-migration.md)).
- **Dead secret-bearing code removed.** The unused PIN-HMAC helpers (and the
  `VITE_PBKDF2_SALT` / `LEGACY_PBKDF2_SALT` they used) are deleted.
- **PIN brute-force limiter now persists.** Failure counts and lockouts are stored
  in `chrome.storage.local`, so terminating the service worker (which previously
  reset the in-memory counter) no longer lets an attacker bypass the lock. Policy
  is unit-tested (`extension/test/pin-throttle.test.mjs`).
- **Still open (Step B):** rotating `SEALX_KEY` itself (so the leaked pepper is
  dead) — deferred because it changes record ids and invalidates already-exported
  encrypted key bundles; tracked in the migration doc.


## Fixing a failed gate

- **Secret found**: remove it, move it to an env var / secret store. If it was
  already pushed, **rotate it** — removing it from history alone is not enough.
- **High/critical dependency**: `cd extension && npm audit fix`, then commit the
  updated `extension/package-lock.json`.
- **Semgrep ERROR**: fix the code, or for a verified false positive add an inline
  `// nosemgrep: <rule-id> -- <justification>`.

## Bypassing (emergency only)

`git commit --no-verify` / `git push --no-verify` skips local hooks, but **CI runs
every gate regardless** and a red CI blocks merge. Use only to unblock a stuck
local workflow, never to smuggle a secret past review.
