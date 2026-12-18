#!/usr/bin/env bash
# Secret scan over the FULL git history (what CI enforces).
#
# This is the strict gate: it will be RED while a known secret remains in
# history (e.g. LEGACY_SEALX_KEY) until it is rotated and history rewritten.
# For a quick pre-commit-style check of only staged files, the pre-commit hook
# runs `gitleaks git --staged`.
set -euo pipefail

REPO_ROOT="$(git rev-parse --show-toplevel)"
# shellcheck source=./lib.sh
source "$REPO_ROOT/scripts/security/lib.sh"

echo "▶ Secret scan (full git history)…"
if ! gitleaks_run_history; then
  cat >&2 <<'EOF'

✖ Secret scan failed: a credential exists in the git history.
  Rotate the secret, then remove it from history (e.g. git filter-repo).
  See SECURITY.md → "What the gates currently flag".
EOF
  exit 1
fi

echo "✔ No secrets found in git history."
