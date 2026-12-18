# Releasing

Three packages are published to the **public npm registry**:

- `sealx-core` (`packages/sealx-core`) — leaf, depends on nothing internal.
- `sealx-message` (`packages/sealx-message`) — depends on `sealx-core`.
- `sealx-sdk` (`packages/sealx-sdk`) — depends on `sealx-core` + `sealx-message`.

Internal deps use the pnpm **`workspace:^`** protocol, so local builds always use
local code, and `pnpm publish` rewrites `workspace:^` to the real `^x.y.z` at pack
time. Versions + internal ranges are managed by [Changesets](https://github.com/changesets/changesets).

## Normal flow (tag-triggered, one command)

**The release command takes the package name(s) you want to bump-and-release**, plus an
optional bump level (default `patch`):

```bash
pnpm run release:packages -- sealx-sdk            # patch-bump sealx-sdk → commit → tag → push
pnpm run release:packages -- sealx-sdk minor      # minor bump instead
pnpm run release:packages -- sealx-core sealx-sdk # two packages in one release
pnpm run release:packages -- all                  # every package (patch)
pnpm run release:packages -- all minor            # every package (minor)
pnpm run release:packages -- sealx-sdk --dry-run  # preview versions only; writes nothing
```

It is the whole release: it bumps the named packages' versions, consumes any changesets that
target **only** those packages, bumps the umbrella (tag) version, commits, tags
`packages-v<version>`, and pushes `--follow-tags`. Pushing the tag triggers
`.github/workflows/release-packages.yml`, which builds the workspace and runs
`pnpm publish -r` — publishing only the packages whose version is **not yet on the registry**
(in dependency order: core → message → sdk), i.e. exactly the ones you named.

**Recommended discipline:** still record a changeset (`pnpm changeset`) with the PR that makes
a package change — the release command consumes matching changesets so they don't double-bump,
and the changeset text is the changelog record. But the command above works with or without
pending changesets: it bumps whichever packages you name.

Publishing is **tag-triggered on purpose**: it never opens a pull request, so the org's
"GitHub Actions may not create PRs" policy is irrelevant and **only the npm token is needed**
(no PAT). `release-extension.yml` uses the same tag-triggered pattern.

Internal dependency ranges need no manual edits: deps use pnpm's `workspace:^`, so a dependent
gets its dep's current version rewritten to `^x.y.z` at pack time.

## Manual / local

```bash
pnpm changeset              # (optional) record a change summary for the changelog
pnpm run release:packages -- <pkg...|all> [patch|minor|major] [--dry-run]

pnpm exec changeset version # apply pending changesets locally (no publish) — the old path
pnpm -r build               # build all packages from local sources

# or publish straight from a local machine with the npm token in the env
# (no --provenance: that needs GitHub OIDC, which only exists in CI):
NODE_AUTH_TOKEN=… pnpm publish -r --access public --no-git-checks
```

`pnpm publish -r` needs an npm auth token (the **`SEALX_SIGNER_NPM_TOKEN`** secret) and
publishes with `--provenance` (OIDC in CI). Dry-run a single package with:
```bash
pnpm --filter sealx-sdk pack --pack-destination /tmp   # inspect the packed manifest
```

## Prerequisites (one-time)

- Repository secret **`SEALX_SIGNER_NPM_TOKEN`** — an npm **automation token** with publish
  rights to the three packages. (The name `NPM_TOKEN` was the historical secret, kept only
  because the old changesets/action flow read that env var for registry detection; the
  tag-triggered flow runs `pnpm publish`, which authenticates via `NODE_AUTH_TOKEN` — set
  from `SEALX_SIGNER_NPM_TOKEN`.)
- Repository secrets for the extension release: `CHROME_EXTENSION_ID`, `CHROME_CLIENT_ID`,
  `CHROME_CLIENT_SECRET`, `CHROME_REFRESH_TOKEN` (see `scripts/setup-cws-oauth.mjs`).
- Provenance uses GitHub OIDC (`id-token: write` already set in the workflow) — no token
  needed for that path, and it works only inside CI.

### Setting / rotating secrets from a local `.env` (recommended)

Don't paste tokens into `gh secret set --body` (they land in shell history). Instead keep them
in a **local, git-ignored** `.env` and let the script push them:

```bash
cp .env.example .env      # one-time: fill it in (it is git-ignored, mode 600)
npm run secrets:set       # reads .env → runs `gh secret set <NAME>` per key, value via STDIN
npm run secrets:set -- --dry-run   # preview without writing
```

`scripts/set-github-secrets.mjs` pipes each value on **stdin**, so the token never appears in
argv, `ps`, history, or a log — it prints only the name and length. It reads `.env` (root) and
`scripts/.cws-credentials.env` (written by `setup-cws-oauth.mjs`); missing keys are skipped. To
rotate: edit `.env`, re-run `npm run secrets:set`, then update the date in `ci-tokens.json`.

### Token expiry (so a release never dies at the wrong time)

Every CI credential and its expiry/review date is recorded in **`scripts/ci-tokens.json`**.
Two guards read it:

- `node scripts/check-token-expiry.mjs` runs as a **preflight in `release-packages.yml`**, so a
  lapsed npm token fails fast instead of mid-publish.
- `.github/workflows/token-expiry.yml` runs it **daily** and fails once a token is past its
  `expiresOn` date (GitHub surfaces the failed scheduled run to the repo owners); it warns 30
  days ahead.

When you rotate a token:

1. Create the new token at the provider (npm → Access Tokens → *Automation*, if publishing).
2. Put it in `.env` and push it: edit `.env`, then `npm run secrets:set` (see above).
3. **Update `scripts/ci-tokens.json`** — set `setOn` to today and `expiresOn` to the new date.
   Forgetting this step is exactly what the guard exists to catch, so don't skip it.
4. Delete the old token at the provider.

> `null` in `expiresOn` (or `"none"`): `"none"` means "no fixed expiry" (client id / store id);
> a missing date is reported as a *warning* so it is never silently forgotten.

## Upgrade compatibility (existing installs)

A stored key's primary key is `SHA256(hashPin(userPin)) = SHA256(SHA256(userPin + pepper))` — the
pepper is part of the record id **and** the PBKDF2 password. The pepper is now **generated
per-install at runtime** (`src/entries/background/utils/install-pepper.js`, persisted to
`chrome.storage.local`), so there is nothing to configure and no build-time value that can brick
an upgrade.

- **Existing users.** A wallet created under the old public pepper still lives under that id. The
  unlock path resolves by BOTH materials (install-pepper first, then the retained public pepper via
  `hashPinLegacy`), so an existing user keeps unlocking with the same PIN on the first login after
  the update — nothing has to migrate for the wallet to work. The migration itself runs **only** when
  the user accepts the prompt on the `/security-upgrade` screen (`migrateSessionKey` → `KEY_MIGRATE`):
  it rewrites the record under the install pepper, verifies the re-encrypted copy, and TOMBSTONES the
  legacy row (`retired`/`retiredAt`) rather than deleting it. It is deliberately NOT chained before
  login/export/import/reset: `KEY_MIGRATE` verifies the PIN against the persistent throttle, so
  chaining it billed one typo twice (10 attempts became 5) and rotated the pepper without consent.
  KDF strength (100k → 600k) still upgrades per record on the same unlock — and keeps the record's
  `pepperKind` honest (a legacy row that only got a KDF bump must still report as legacy, or its
  upgrade prompt disappears). All of it is best-effort: a failed migration leaves the old record
  working.
- **The public pepper literal must stay compiled in.** It is the ONLY thing that can locate
  pre-upgrade records, and it is public (committed to git history), so unlike a real secret it must
  NOT be deleted. A guard test asserts it is present. `hashPinLegacy` throws rather than derive
  against a missing pepper.
- **What this fixes, and what it does not.** A per-install random pepper defeats cross-user
  precomputation against the once-public pepper (an attacker can no longer compute `SHA256(pin +
  pepper)` once and match everyone). It does NOT defend against a copy of the whole extension
  profile, where the pepper and the ciphertext live together — that remains on PIN entropy, the
  600k KDF, and the persisted PIN throttle.
- **Rollback.** Because the legacy row is tombstoned (kept, decryptable by an older build that only
  knows the public pepper) rather than deleted, rolling the store back below this build still
  unlocks — until the user re-forwards. Records rewritten with `kdfVersion: 2` are NOT decodable by
  builds before `6628fce` (they hardcode 100k and ignore the field), so do not roll back below that
  build regardless. Two exceptions to the tombstone window: importing a backup (`initializeSealx`)
  wipes the whole key store **including tombstones** — that is intentional, since an import replaces
  the wallet and rolling back would resurrect a superseded private key — and a PIN reset deletes the
  old-material row rather than retiring it, so the previous PIN must keep working nowhere.
- **Backups are now self-describing (v2).** Export writes
  `{"magic":"SEALX-EXP","formatVersion":2,…}` — plain JSON with its own `kdf.mode`/`kdf.iterations`/
  `kdf.salt`, its wallet address in the header (authenticated as AES-GCM additional data), and a
  payload keyed by the recovery password alone. Import dispatches on the format BEFORE spending any
  PBKDF2 and distinguishes wrong-password / damaged / from-a-newer-format. v1 files still import,
  including the pre-`pkKdf` MD5 variant, and a v1 file is flagged to the user because it cannot say
  which wallet it holds. Rollback note: a v2 backup is a NEW generation — an OLDER build cannot open
  it, so keep the previous ZIP until the checklist below passes.
- **Backups stay portable.** The export envelope is keyed with `hashPinLegacy(tpPin)`, i.e. the
  public-pepper material, which is identical on every installation. Keying it with the per-install
  pepper would have made a backup re-exported after the upgrade impossible to open after a reinstall
  or on a new machine — the pepper is not part of the backup's security (the recovery password is),
  so binding the file to it only bought fragility. Import tries the install-independent candidate
  first, then the install-pepper one. Consequence for releases: a bundle written by this build is
  also readable by *older* builds, so it does not add a rollback boundary.
- **New permission: `clipboardWrite`.** The export screen generates the recovery password and offers
  Copy, so it needs clipboard write access (`extension/manifest/manifest.json`). It changes no stored
  data and no upgrade behaviour; the copy path already falls back to a selection-based copy and tells
  the user to copy manually if both fail. Expect it in the Chrome Web Store permission disclosure.
- **One-time PIN re-entry.** An update clears `chrome.storage.session` (where the per-login auth
  secret lives, never persisted by design), so the first use after an update asks for the PIN.
- **Site bindings re-link once.** `connect` and the POPUP relay resolve the site from the transport
  origin instead of the page-claimed `header.host`. A dApp that connected under a host other than
  its own origin needs one re-bind; private keys and addresses are unaffected.
- **Verify with the same build mode.** `vite-config/base.ts` injects a manifest `key` only for dev
  builds, so a dev-loaded extension and the store package have different IDs and therefore
  different storage. Test upgrades against the store-mode package.

Pre-publish upgrade check (the side panel cannot be driven by Playwright — do this by hand):

> A tickable worksheet version of these steps — with a metadata header, per-step checkboxes, and the
> code/test anchors — lives in [`docs/release-qa-checklist.md`](docs/release-qa-checklist.md). This
> prose is the *why*; that document is what a tester runs and signs off against.

1. Install the previous store version → initialize → sign once → export a backup.
2. Load the new build over it → unlock with the SAME PIN (dual-material must find the old record;
   a *wrong* PIN must cost exactly ONE throttle attempt, not two) → confirm the Security Upgrade
   prompt actually appears (it is derived from the live record's `pepperKind`; if the transparent KDF
   bump mislabels the row the prompt silently never shows) → accept it and confirm the record
   migrated (`pepperKind: 'install'`, legacy row `retired: true`) and signing works.
3. Re-export, then import that file into a **different profile / clean install** — this is the check
   that the bundle key is install-independent. Then import the OLD backup here (both tpPin materials
   must still be tried). While re-exporting, verify the recovery-password flow: a 20-character
   password is generated for you, **Export Now stays disabled until you tick "I have saved this
   password"**, Copy puts the exact displayed string on the clipboard (what you saw is what was
   encrypted), Regenerate resets that confirmation, and the custom-password path rejects anything
   under 12 characters or with only two character classes. The clean-install import must succeed
   with the **generated** password, and importing the OLD backup must still succeed with its
   short (≥6) password — import has no minimum on purpose.
   Also confirm the new file is the v2 shape (`head -c 80 sealx.key` shows `{"magic":"SEALX-EXP"`), and
   that a deliberately wrong password reports the FILE as the problem (not the password): the old
   behaviour sent people hunting for a good password when the file was fine.
4. Click "Later" three times across logins: the 4th login must NOT interrupt, and Key Management must
   still show the badge entry point.
5. Confirm a brand-new install on the new build provisions a pepper, creates a record under it, and
   shows **no** upgrade prompt.
6. PIN screens (new wallet + Change PIN): typing `123456` (or `aaaaaa`, `qwerty`, `password`) must
   produce the "This PIN is easy to guess" dialog with **Use it anyway** working — the policy is
   advisory, and a blocked path would be a regression, not a win. "Choose a different PIN" must clear
   the input and let a second attempt through. Paste `My P@ss1234` and confirm the notice says only
   6 letters/numbers were kept. Then verify a mixed-case PIN (`Ab1234`) unlocks, and that
   `ab1234` is **rejected** — the PIN is case-sensitive end to end.
7. Weak-PIN advisory on an EXISTING wallet (the case this exists for): load the new build over an
   install whose PIN is `123456`, unlock once — Home must offer "Change PIN", and *declining it* must
   leave the wallet fully usable. Change it to a mixed-case PIN and confirm the prompt does NOT come
   back on the next login (the fresh `strong`/new verdict replaces the old `weak`). If you used
   "Use it anyway" when setting it, Home must go straight to the Key Management badge instead of
   interrupting; after three declined prompts the interrupt must stop and the badge must remain.
8. Keep the previous ZIP available until step 2 passes in a staged rollout.

## Notes

- The extension is released separately via `.github/workflows/release-extension.yml`
  on an `extension-v*` tag (Chrome Web Store).
- `sealx-sdk/CHANGELOG.md` is hand-curated and tracked; Changesets is configured
  with `changelog: false` so it only manages versions and tags, not changelog files.
