#!/usr/bin/env bash
# Install repo-managed git hooks by pointing core.hooksPath at .githooks/.
#
# Hooks live in the repo (versioned) rather than .git/hooks (per-clone, untracked),
# so the whole team gets them after `npm install` (wired via package.json prepare).
#
# Run manually:  scripts/security/install-hooks.sh
set -euo pipefail

REPO_ROOT="$(git rev-parse --show-toplevel)"

git -C "$REPO_ROOT" config core.hooksPath .githooks
chmod +x "$REPO_ROOT"/.githooks/* 2>/dev/null || true
chmod +x "$REPO_ROOT"/scripts/security/*.sh 2>/dev/null || true

echo "✔ Git hooks installed (core.hooksPath=.githooks)."
echo "  • pre-commit : blocks staged secrets (gitleaks)"
echo "  • pre-push   : blocks secrets in commits being pushed + high/critical deps"
echo "  Bypass once with --no-verify; CI re-runs every gate regardless."
