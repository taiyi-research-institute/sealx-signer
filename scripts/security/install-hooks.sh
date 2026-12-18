#!/usr/bin/env bash
# Install repo-managed git hooks by pointing core.hooksPath at .githooks/.
#
# Hooks live in the repo (versioned) rather than .git/hooks (per-clone, untracked),
# so the whole team gets them after `npm install` (wired via package.json prepare).
#
# Run manually:  scripts/security/install-hooks.sh
set -euo pipefail

# Never wire hooks in CI. The managed hooks are a LOCAL developer convenience;
# the publish workflows run `pnpm install` (which fires package.json's `prepare`
# → this script) and then `changesets/action` performs its OWN `git commit`. If
# the hooks were installed here, that commit would fire the pre-commit secret
# scan, which needs gitleaks and fails on the runner (no gitleaks on PATH) —
# turning every Release Packages run red. CI enforcement is the server-side
# `security.yml` workflow, which no local hook can bypass, so installing hooks in
# CI adds only failure modes and zero coverage.
if [ -n "${GITHUB_ACTIONS:-}" ] || [ -n "${CI:-}" ]; then
    echo "• install-hooks: CI detected (GITHUB_ACTIONS=${GITHUB_ACTIONS:-} CI=${CI:-}) — skipping hook install (local-only convenience)." >&2
    exit 0
fi

# Not a git checkout (e.g. an `npm pack` tarball or a CI artifact): nothing to do.
if ! REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null)"; then
    echo "• install-hooks: not a git repository — skipping hook install." >&2
    exit 0
fi

git -C "$REPO_ROOT" config core.hooksPath .githooks
# Make the hooks and security scripts executable. Do not swallow failures: git
# silently skips non-executable hooks, which would disable every local gate.
chmod +x "$REPO_ROOT"/.githooks/pre-commit "$REPO_ROOT"/.githooks/pre-push
chmod +x "$REPO_ROOT"/scripts/security/*.sh

# shellcheck source=./lib.sh
source "$REPO_ROOT/scripts/security/lib.sh"
if ! verify_hooks_installed; then
    echo "✖ install-hooks: hooks are still not wired after install — fix core.hooksPath/permissions above." >&2
    exit 1
fi

echo "✔ Git hooks installed (core.hooksPath=.githooks)."
echo "  • pre-commit : blocks staged secrets + private-key/keystore files"
echo "  • pre-push   : blocks secrets in commits being pushed + deps + code audit + tests"
echo "  Bypass once with --no-verify; CI re-runs every gate regardless."
