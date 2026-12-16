# Releasing

Three packages are published to the **public npm registry**:

- `sealx-core` (`packages/sealx-core`) — leaf, depends on nothing internal.
- `sealx-message` (`packages/sealx-message`) — depends on `sealx-core`.
- `sealx-sdk` (`packages/sealx-sdk`) — depends on `sealx-core` + `sealx-message`.

Internal deps use the pnpm **`workspace:^`** protocol, so local builds always use
local code, and `pnpm publish` rewrites `workspace:^` to the real `^x.y.z` at pack
time. Versions + internal ranges are managed by [Changesets](https://github.com/changesets/changesets).

## Normal flow (automated)

1. **Record a change.** In the PR that makes a change affecting a package:
   ```bash
   pnpm changeset
   ```
   Pick the package(s) and bump (patch/minor/major); write a summary. Commit the
   generated `.changeset/*.md` with the PR.
2. **Merge to `main`.** CI (`.github/workflows/release-packages.yml`) opens (or
   updates) a **"Version Packages"** PR that runs `changeset version` — bumping the
   version(s) and updating internal dependency ranges as needed.
3. **Merge the Version PR.** CI then runs `pnpm publish -r`, which publishes only the
   changed packages **in dependency order** (core → message → sdk) and creates
   `pkg@version` git tags.

No manual version editing or dependency-range edits are needed — they are derived
from the changesets.

## Manual / local

```bash
pnpm changeset            # record a changeset
pnpm run version-packages # apply bumps + update the lockfile (no publish)
pnpm -r build             # build all packages from local sources
pnpm run ci:publish       # pnpm publish -r (rewrites workspace:^) + changeset tag
```

`pnpm run ci:publish` needs an npm auth token (`NPM_TOKEN`) and publishes with
`--provenance` (OIDC in CI). Dry-run a single package with:
```bash
pnpm --filter sealx-sdk pack --pack-destination /tmp   # inspect the packed manifest
```

## Prerequisites (one-time)

- Repository secret **`NPM_TOKEN`** with publish rights to the three packages.
- Provenance uses GitHub OIDC (`id-token: write` already set in the workflow).

## Upgrade compatibility (existing installs)

A stored key's primary key is `SHA256(hashPin(userPin)) = SHA256(SHA256(userPin + SEALX_KEY))` —
the pepper is part of the record id **and** of the PBKDF2 password. So the pepper env values decide
whether an upgrade is invisible to existing users or bricks them:

- **No rotation (today's default).** `VITE_SEALX_KEY` must equal the historical pepper already
  compiled into `src/core/background/index.ts:15-17` (the public `LEGACY_SEALX_KEY` literal).
  Any other value while `VITE_SEALX_KEY_VERSION < 2` locks every existing user out of a build that
  compiled cleanly — `vite-config/base.ts` check 4 now fails the build instead of shipping it.
- **Rotating (Step B).** Set the three together: `VITE_SEALX_KEY` = new secret,
  `VITE_SEALX_KEY_VERSION=2`, `VITE_LEGACY_SEALX_KEY` = the real old pepper. Never delete the
  literal fallback in `core/background/index.ts`: it is what still locates pre-rotation records if
  a secret is missing, and `hashPinLegacy` throws without it (fail-loudly by design).
  The panel holds both materials and runs `migrateSessionKey` **before** login/export/import/reset
  (`popup/components/login/index.tsx:169`); the background decrypts with the old material,
  re-encrypts, verifies the new record, then swaps — so a failed migration leaves the old record
  intact. KDF strength (100k → 600k) upgrades per record on the same unlock.
- **Rollback is not safe past the KDF change.** Records rewritten with `kdfVersion: 2` cannot be
  decoded by builds before `6628fce` (they hardcode 100k and ignore the field). Once the release is
  live and users have unlocked, do not roll the store back below that build — stage forward instead.
- **One-time PIN re-entry.** An extension update clears `chrome.storage.session`, which is where the
  per-login auth secret lives (never persisted, by design), so the first use after an update asks
  for the PIN.
- **Site bindings re-link once.** `connect` and the POPUP relay now resolve the site from the
  transport origin instead of the page-claimed `header.host`. A dApp that connected under a host
  other than its own origin needs one re-bind; private keys and addresses are unaffected (host is
  not part of the key material).
- **Verify with the same build mode.** `vite-config/base.ts` injects a manifest `key` only for dev
  builds, so a dev-loaded extension and the store package have different IDs and therefore
  different storage. Test upgrades against the store-mode package.

Pre-publish upgrade check:

1. Build with `SEALX_REQUIRE_SECRETS=1` and the intended `VITE_*` pepper values.
2. Install the previous store version → initialize → sign once → export a backup.
3. Load the new build over it → unlock with the same PIN → confirm the record migrated
   (`kdfVersion` / `pepperVersion` stamped) and signing works → then import the old backup.
4. Keep the previous ZIP available until step 3 passes in a staged rollout.

## Notes

- The extension is released separately via `.github/workflows/release-extension.yml`
  on an `extension-v*` tag (Chrome Web Store).
- `sealx-sdk/CHANGELOG.md` is hand-curated and tracked; Changesets is configured
  with `changelog: false` so it only manages versions and tags, not changelog files.
