#!/usr/bin/env bash
# Dependency vulnerability audit.
#
# Fails on HIGH or CRITICAL advisories in the extension's *production* deps.
# Uses `npm audit` against the committed extension/package-lock.json so results
# are deterministic in CI and locally. Dev-only advisories are advisory only.
#
# Usage:
#   scripts/security/audit-deps.sh            # gate (exit 1 on high/critical prod)
#   scripts/security/audit-deps.sh --all      # also audit dev deps (advisory)
set -euo pipefail

REPO_ROOT="$(git rev-parse --show-toplevel)"
EXT_DIR="$REPO_ROOT/extension"

if [[ ! -f "$EXT_DIR/package-lock.json" ]]; then
  echo "✖ extension/package-lock.json is missing — run 'npm install' in extension/ and commit the lockfile." >&2
  exit 1
fi

cd "$EXT_DIR"

echo "▶ Auditing extension production dependencies (high/critical gate)…"
if ! npm audit --audit-level=high --omit=dev; then
  cat >&2 <<'EOF'

✖ Dependency gate failed: HIGH or CRITICAL vulnerability in production deps.
  Fix:  cd extension && npm audit fix   (then commit extension/package-lock.json)
  The gate is intentionally HIGH/CRITICAL; moderate/low are tracked, not blocking.
EOF
  exit 1
fi

if [[ "${1:-}" == "--all" ]]; then
  echo "▶ Full audit (including dev deps, advisory):"
  npm audit || true
fi

echo "✔ Dependency audit passed (no high/critical advisories in production deps)."
