#!/usr/bin/env bash
# Secret scan over the FULL git history (the strict, local/on-demand scan).
#
# Strict on NEW secrets: the two known historical public constants
# (LEGACY_PEPPER / LEGACY_PBKDF2_SALT) are precisely allowlisted in
# .gitleaks.toml (exact values only — see the justification there), so this
# scan is green. Any other credential in history still fails it. In CI the
# full-history scan runs as a SCHEDULED/DISPATCH ADVISORY job (SARIF,
# non-blocking); the BLOCKING gate is the delta scan (pre-commit staged +
# pre-push pushed range) plus this local check.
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
  See SECURITY.md → "Known legacy values" for the exact-value allowlist.
EOF
  exit 1
fi

echo "✔ No secrets found in git history."
