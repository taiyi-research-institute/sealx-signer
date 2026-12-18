#!/usr/bin/env bash
# Secret scan over the FULL git history (the strict, local/on-demand scan).
#
# This is the strict scan: it stays RED while a known secret remains in history
# (e.g. LEGACY_SEALX_KEY) until it is rotated and history rewritten. In CI the
# full-history scan runs as a SCHEDULED ADVISORY job (SARIF, non-blocking); the
# BLOCKING gate is the delta scan (pre-commit staged + pre-push pushed range).
# Run this locally / on demand via: scripts/security/audit-secrets.sh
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
