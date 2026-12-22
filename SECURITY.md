# Security Gates

This repository enforces its gates **locally** (git hooks) and **server-side**
(GitHub Actions). A change cannot be pushed or merged if any blocking gate fails.

| Gate | Tool | Blocks on | Where |
|------|------|-----------|-------|
| Secret scanning (delta) | [gitleaks](https://github.com/gitleaks/gitleaks) | any **new** credential in staged changes / pushed commits | pre-commit, pre-push, CI (blocking) |
| Secret scanning (full history) | gitleaks | any credential in history — **advisory** (SARIF), not gating; blocking locally via `security:secrets` | CI schedule/dispatch only |
| Forbidden files | bash | staging private keys / keystores / PEM private-key bodies | pre-commit |
| Dependency audit | `npm audit` | HIGH / CRITICAL advisory in extension production deps | pre-push, CI |
| Dependency audit (OSV) | [osv-scanner](https://github.com/google/osv-scanner) | HIGH / CRITICAL advisory in the **pnpm workspace** (covers linked `packages/*` runtime deps npm audit misses) | pre-push, CI |
| Code audit | [Semgrep](https://semgrep.dev) | ERROR-severity finding in `extension/src` **+ `packages/*/src`** | pre-push, CI |
| Lint | ESLint | any error (`eslint .`) | pre-push, CI |
| Typecheck | `tsc` baseline ratchet | any **new** TS error vs the committed baseline | pre-push, CI |
| Unit tests | `node --test` | any failing test | pre-push, CI |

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
npm run security:secrets   # gitleaks full-history scan (strict; green — legacy constants allowlisted)
npm run security:deps      # dependency audit (npm audit; add --all for dev deps)
npm run security:osv       # OSV.dev audit over the pnpm workspace (add --all for full list)
npm run security:code      # semgrep gate (ERROR) over extension/src + packages/*/src; --all prints all
npm run security:all       # everything
```

Runtime + build-tool dependency advisories are pinned away via root `package.json`
`"pnpm.overrides"` (dompurify, lodash, ws, brace-expansion, picomatch); refresh an
override when a new advisory lands. The OSV gate scans `pnpm-lock.yaml` so the
linked `packages/*` deps are covered, not just `extension/`.

The quality gates run from `extension/`:

```bash
cd extension
npm run lint             # ESLint (errors block; warnings are advisory)
npm run typecheck:gate   # fail only on NEW tsc errors vs scripts/typecheck-baseline.json
npm run typecheck        # regenerate the baseline (only for an intentional change)
npm test                 # node --test unit suite
```

Scripts live in `scripts/security/`. The gitleaks policy (allowlist of verified
non-secrets + the high-entropy-hex rule) is in [`.gitleaks.toml`](./.gitleaks.toml);
Semgrep rules are in [`.semgrep.yml`](./.semgrep.yml); the typecheck baseline is
[`scripts/typecheck-baseline.json`](./scripts/typecheck-baseline.json).

## Known legacy values (reviewed false positives — exact-value allowlist)

- **`LEGACY_PEPPER`** (`extension/src/entries/background/utils/install-pepper.js`, referenced from
  `core/background/index.ts`) — the historical (pre-install-pepper) public pepper. It exists in the
  git history. It is a **public, non-secret** value kept compiled-in solely as a *locator* so
  pre-existing records can still be found and migrated; it is no longer env-overridable (the *current*
  pepper is generated per-install at runtime). Its exact literal plus the removed
  `LEGACY_PBKDF2_SALT` literal are on the gitleaks **global allowlist** (`[allowlist].regexes` —
  exact values only, no path/commit/rule exemption). The four code-scanning alerts these produced
  (#1–#4) were reviewed and dismissed as false positives on 2026-12-22, so the scheduled
  full-history advisory job is now **green**; the *real* cross-user-precomputation fix
  (per-install pepper) has shipped. The **delta** scans still block any *other* new secret,
  including a different high-entropy hex value in the same file.
- **(Removed)** `LEGACY_PBKDF2_SALT` — it lived only in the dead
  `deriveHMACKeyFromPIN`/`signMessageWithPIN`/`verifyMessageWithPIN` code (no callers),
  which has been deleted. The constant is gone from the working tree, dependencies,
  and build output; it remains only in historical commits (now allowlisted by exact value).
- **MD5 in `extension/src/core/utils/helper.ts`** — used to derive a decryption key
  for *legacy* `pkKdf` records. Semgrep raises a WARNING (advisory, not blocking).

Today `npm run security:deps`, `npm run security:code` and the strict
`npm run security:secrets` (full history) all pass. Only the two exact, reviewed
legacy constants are allowlisted; any new credential still fails the full-history
scan and blocks via the delta gate. A `workflow_dispatch` also runs a delta
self-check — it never forces `--all` on the blocking gate (that used to make
every manual run red on the 4 already-dismissed historical findings).

### Mitigations already shipped

- **No pepper is shipped, and there is nothing to inject.** The old build-time pepper
  (`VITE_SEALX_KEY` + `_VERSION` / `_LEGACY_SEALX_KEY`) and the `SEALX_REQUIRE_SECRETS`
  build guard were **removed**: `hashPin` now derives from a per-install random pepper
  generated at runtime (`utils/install-pepper.js`) and stored in `chrome.storage.local`, so
  a release has no pepper secret to configure (`extension/vite-config/base.ts` documents the
  removal). A fresh install is born on the new pepper; a pre-upgrade install is detected and
  prompted to rotate once the user unlocks (see `docs/wallet-kdf-migration.md`). The
  historical public pepper survives only as a compiled-in *locator* constant for old records
  (it is public by design — `extension/src/entries/background/utils/install-pepper.js`).
  `release-extension.yml` builds strictly from the `extension-v*` tag's commit, so what is
  published is what was reviewed.
- **Wallet storage hardened transparently.** Records are now encrypted with a
  stronger KDF (PBKDF2 100k → 600k) and legacy records are **auto-upgraded on the
  next unlock** without changing the user's PIN (see
  [`docs/wallet-kdf-migration.md`](./docs/wallet-kdf-migration.md)).
- **Dead secret-bearing code removed.** The unused PIN-HMAC helpers (and the
  `VITE_PBKDF2_SALT` / `LEGACY_PBKDF2_SALT` they used) are deleted.
- **No credential ever reaches the console.** The panel screens that handle a PIN or a recovery
  password log lengths and booleans only (`{ valueLen: value.length }`), never the value — including
  object *shorthand* (`{ value,`), which shipped a raw-PIN trace on every unlock in v0.0.52 because the
  original `value:` rule could not see it. `extension/test/secret-sinks.test.mjs` walks every
  `console.*` span (and every commented-out one) in those files, and carries negative controls proving
  the shorthand, positional and `key:` forms all bite.
- **PIN brute-force limiter now persists.** Failure counts and lockouts are stored
  in `chrome.storage.local`, so terminating the service worker (which previously
  reset the in-memory counter) no longer lets an attacker bypass the lock. Policy
  is unit-tested (`extension/test/pin-throttle.test.mjs`).
- **Per-install pepper (replaces the public build pepper).** Record identity is
  `SHA256(SHA256(userPin + pepper))`, so the pepper is part of every stored key's id and password.
  It used to be a single build-time literal committed to git history — public to every attacker,
  enabling cross-user precomputation (`SHA256(pin + pepper)` once, match all users). The pepper is
  now generated **once per installation** (`crypto.getRandomValues`) in
  `extension/src/entries/background/utils/install-pepper.js` and stored in `chrome.storage.local`;
  `hashPin` reads it (async) and no env/CI value is involved. The historical public pepper is kept
  compiled-in as a *locator only* so pre-existing records can still be found — `hashPinLegacy`
  throws rather than derive a wrong id.
  What it defeats: cross-user precomputation (adversary with a harvested record + the old public
  pepper). What it does NOT claim: defense against a copy of the whole profile, where the pepper
  and ciphertext sit together — that stays on PIN entropy + the 600k KDF + the persisted throttle.
  Existing users keep unlocking (dual-material resolution, `utils/record-candidates.js`); the rewrite
  itself runs **only** when the user accepts the prompt on `/security-upgrade`. It is not chained
  before other PIN-bearing operations, because `KEY_MIGRATE` verifies the PIN against the persistent
  throttle and chaining billed one typo twice. It verifies the re-encrypted copy, then TOMBSTONES the
  legacy row (`retired`) so rollback stays possible, and every rewrite stamps `pepperKind` from the
  material that actually MATCHED — a legacy row that only received a KDF bump must keep reporting
  itself legacy, or its upgrade prompt silently disappears forever. Pinned by
  `extension/test/record-identity.test.mjs`, `extension/test/install-pepper.test.mjs`,
  `extension/test/record-candidates.test.mjs` and `extension/test/pepper-stamp.test.mjs`.
- **Backup recovery password is generated, not typed.** The export screen creates the recovery
  password with `crypto.getRandomValues` (`extension/src/entries/popup/utils/recovery-password.js`,
  20 characters over a 56-symbol confusable-free alphabet ≈ 116 bits), shows it once, offers Copy /
  Regenerate, and will not export until the user confirms they saved it offline. A hand-written
  password is still accepted but must clear a real floor (≥12 characters, ≥3 character classes, no
  dictionary word, no 4-character run/sequence/keyboard row, no leading or trailing whitespace).
  This is the secret that matters for a stolen backup file: it is checked offline, forever, with no
  throttle — the old "at least 6 characters" rule was ~40 bits. **Import keeps no minimum**, so
  backups written under the old rule stay restorable. Pinned by `extension/test/recovery-password.test.mjs`.
- **Weak-PIN guidance at set time (advisory, never a block).** `extension/src/entries/popup/utils/pin-policy.js`
  owns the one rule the PIN boxes enforce (6 alphanumeric characters, case preserved) and rates a PIN:
  same character, ascending/descending run, keyboard row, repeated unit, or a wordlist entry (matched
  case-insensitively and by its first six characters, because a 6-box field turns "password" into
  "passwo") is **weak**; a single-character-class PIN is **fair**. The initialize and reset screens show
  the reason and, for a weak PIN, require one explicit "Use it anyway" before any key material is
  created — declining clears the input. It never blocks, by decision: the PIN stays 6 characters for
  memorability, and a forced shape nobody can remember is traded for a sticky note, which is a worse
  secret. The same rule now reports discarded input (`only 6 letters and numbers are kept`) instead of
  silently mangling a pasted value into a different PIN than the user meant. Proofs:
  `extension/test/pin-policy.test.mjs` (including that nothing in the PIN path case-folds, and that
  `SHA256('Ab1234'+pepper)` and `SHA256('ab1234'+pepper)` resolve to different record ids).
- **A PIN that was weak before this build is re-flagged after login.** The SW never sees a raw PIN,
  so the PANEL rates it at the one moment it holds one (a successful unlock) and reports only the
  verdict — level + reason codes, never the PIN or its material — over a panel-only topic (`isPanelOrigin`).
  `securityStatus` folds that verdict into `needsPinChange`/`pinBadge`, so Home offers "Change PIN" up
  to `MAX_PROMPTS` and then the Key Management entry point carries it, exactly like the other two
  advisories; it never blocks signing. A PIN the user has already acknowledged (the creation/reset
  dialog's "Use it anyway") is recorded with the counter already at the cap, so a knowingly-weak PIN
  is offered quietly rather than re-nagged, and a verdict older than 120 days expires instead of
  nagging forever. (Wallet creation itself cannot rate the PIN — base-info does not exist yet — so a
  freshly created weak PIN is first rated at its first unlock.) Proofs:
  `extension/test/pin-advisory.test.mjs`.
- **Backups are self-describing and tamper-evident (v2).** Export now writes
  `{"magic":"SEALX-EXP","formatVersion":2,…}` (plain JSON, `src/entries/background/utils/backup-v2.js`):
  the KDF mode, iteration count (600k) and salt travel WITH the file, so the work factor can be raised
  without invalidating existing files; the payload is the wallet keyed by the recovery password alone
  (no session ids, no expiry, no pepper, and deliberately no address — a record id is `SHA256(pin
  material)` regardless of address); and the header is authenticated as AES-GCM `additionalData`
  with the decrypted address required to match it, so a swapped, edited or truncated file is refused
  rather than imported. Import decides the format structurally first and reports
  `wrong-password` / `corrupted` / `unsupported-format` separately, instead of the old single
  "Temporary code error"; v1 files (sha256 inner layer) and the pre-`pkKdf` MD5 variant still import.
  Two invariants kept deliberately: a v1 file's inner key is derived from the session INSIDE the file,
  and the imported address is the one the PIN resolves to (never a value read from the file). A v1
  bundle is flagged to the user as "does not record which wallet it holds".
  Proofs: `extension/test/backup-v2.test.mjs`, `extension/test/backup-import.test.mjs`.
- **Known limits / still open:** (1) Backup confidentiality now rests entirely on the recovery
  password: it is generated (~116 bits) rather than typed, the KDF is 600k on new files, and the file
  carries no session- or device-scoped input — but a v1 FILE can still only be opened by the legacy
  reader, whose 100k KDF and session-keyed inner layer are fixed by that format and therefore limited
  by it. (2) The
  PIN stays 6 chars for memorability; entropy of the *login* secret is therefore modest — mitigation
  is the per-install pepper (kills precomputation) + 600k KDF + persisted throttle, plus the weak-PIN
  guidance above (set time) and the post-login re-flag for PINs that predate it. The *backup* secret
  is the offline-brute-forcable one and is now generated
  high-entropy with out-of-band storage (see the bullet above). See RELEASING.md for the
  rollback boundary (`kdfVersion: 2` records and v2 backups are not readable by builds older than
  their format; records written before `6628fce` cannot read `kdfVersion: 2`).
- **Background intake is default-deny.** The content-script bridge relays any message
  carrying a `header`, so trust is decided by transport, not by claimed fields:
  the background stamps `header.senderOrigin` **unconditionally** from the real
  `chrome.runtime.MessageSender`, `isPanelOrigin` pins it to *this* extension's own origin
  (`chrome.runtime.getURL('')`), and `extension/src/entries/background/utils/topic-acl.js`
  lists the only page-reachable topics (`connect`, `close`, `check-initialized`) — every
  other handler must be panel-gated or a unit test fails. Site identity for page traffic is
  derived from the transport (`hostFromTransport`), never from `header.host`, which the
  sending page controls; attacker-supplied numbers/strings are bounded before they reach
  durable storage (`request-policy.js` — e.g. the auto-lock timeout, which previously let any
  website disable itself). Proofs: `extension/test/topic-acl.test.mjs`,
  `extension/test/request-policy.test.mjs`, `extension/test/panel-origin.test.mjs`.
  Note the boundary: this defends the panel **from web pages**, not the panel from its own
  code — an XSS inside an extension page remains full compromise.
- **Site-supplied markup is allowlisted, not merely sanitized.** `signContent.layout.template`
  is attacker HTML and its `domain.salt` check only re-digests the attacker's own inputs, so it
  authenticates nothing. The template is *compiled* inside the sandbox page (its own CSP permits
  the code-generation `_.template` needs; the panel's `script-src 'self'` does not, and the
  sandbox has no `chrome.*` access), and the resulting HTML reaches the panel through a
  frame-identity-authenticated bridge. Before injection, `popup/utils/safe-html.js` now applies
  a strict allowlist — no URI attributes, no `<style>`/`<link>`, no interactive/foreignObject
  elements, `KEEP_CONTENT: false`, and cosmetic-only inline CSS with `position`/`z-index`/
  `inset`/`transform`/`display`/`visibility`/`opacity`/`url()`/`!important` stripped, so hostile
  markup cannot cover the figures it is meant to disclose. CSP already stops injected script
  from *executing*; this stops the redressing, navigation and subresource paths CSP cannot see.
  Proofs: `extension/test/safe-html.test.mjs`. `<img>` is the single audited URI exception:
  absolute `https:` only (no `http:`, no protocol-relative, no `data:`/`blob:`, no credentials),
  never an `.svg`/`.svgz` path, dimensions clamped to 96px, no inline style on the image, and
  `src`/`srcset` stripped from every other element — a rejected icon loses its `src` and requests
  nothing, so it degrades visibly instead of silently.


## Fixing a failed gate

- **Secret found**: remove it, move it to an env var / secret store. If it was
  already pushed, **rotate it** — removing it from history alone is not enough.
- **High/critical dependency**: `cd extension && npm audit fix`, then commit the
  updated `extension/package-lock.json`.
- **Semgrep ERROR**: fix the code, or for a verified false positive add an inline
  `// nosemgrep: <rule-id> -- <justification>`.
- **Lint error**: `cd extension && npx eslint . --fix` (or fix by hand).
- **Typecheck regression**: a new tsc error was introduced. Fix it; only for an
  intentional change regenerate the baseline with `cd extension && npm run typecheck`.
- **Failing unit test**: `cd extension && npm test` and fix.

## Bypassing (emergency only)

`git commit --no-verify` / `git push --no-verify` skips local hooks, but **CI runs
every gate regardless** and a red CI blocks merge. Use only to unblock a stuck
local workflow, never to smuggle a secret past review. Direct pushes to `main`
should be blocked by a branch ruleset requiring these checks — configure that in
GitHub repo settings (it lives outside this repo).
