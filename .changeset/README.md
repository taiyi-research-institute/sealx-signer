# Changesets

This folder holds [Changesets](https://github.com/changesets/changesets) — the
release workflow for the `packages/*` libraries (sealx-core, sealx-message,
sealx-sdk), which are published to the public npm registry.

## Workflow

1. When you make a change that affects a published package, record a changeset:
   ```bash
   pnpm changeset
   ```
   Pick the affected package(s) and the semver bump (patch/minor/major), and write
   a short summary. Commit the generated `.changeset/*.md` file with your PR.
2. On merge to `main`, CI opens a **"Version Packages"** PR that runs
   `changeset version` — bumping versions AND updating internal dependency ranges
   (e.g. `sealx-message`'s `sealx-core` range) automatically.
3. When you merge that PR, CI publishes the changed packages **in dependency
   order** via `pnpm publish -r` (which rewrites `workspace:^` to the real
   `^x.y.z` at pack time) and creates `pkg@version` git tags.

Internal packages depend on each other with the pnpm `workspace:^` protocol, so
local builds always use local code and publish-time rewriting is automatic.

See `RELEASING.md` at the repo root for the full description.
