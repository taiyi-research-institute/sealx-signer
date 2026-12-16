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

## Notes

- The extension is released separately via `.github/workflows/release-extension.yml`
  on an `extension-v*` tag (Chrome Web Store).
- `sealx-sdk/CHANGELOG.md` is hand-curated and tracked; Changesets is configured
  with `changelog: false` so it only manages versions and tags, not changelog files.
