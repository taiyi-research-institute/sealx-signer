#!/usr/bin/env bash
# Code audit (Semgrep) for the extension source.
#
# BLOCKS on ERROR-severity findings (e.g. eval, postMessage wildcard, XSS sinks).
# WARNING-severity findings (e.g. MD5 used for a non-security key) are printed
# for visibility but do not fail the gate — that's the advisory backlog.
#
# Semgrep is required and resolved in this order:
#   1. semgrep on PATH
#   2. local install via `uv run --with semgrep` (no global install needed)
#
# Usage:
#   scripts/security/audit-code.sh           # gate on ERROR severity
#   scripts/security/audit-code.sh --all     # print every finding (still exit 0)
set -euo pipefail

REPO_ROOT="$(git rev-parse --show-toplevel)"
CONFIG="$REPO_ROOT/.semgrep.yml"
TARGET="$REPO_ROOT/extension/src"

if [[ ! -f "$CONFIG" ]]; then
  echo "✖ .semgrep.yml not found at repo root." >&2
  exit 1
fi

run_semgrep() {
  if command -v semgrep >/dev/null 2>&1; then
    semgrep "$@"
  elif command -v uv >/dev/null 2>&1; then
    # Pin a version that still ships Intel-macOS binaries (< 1.183.0).
    uv run --quiet --with 'semgrep==1.182.0' semgrep "$@"
  else
    cat >&2 <<'EOF'
✖ Semgrep is required for the code-audit gate but was not found.
  Install one of:
    brew install semgrep           (macOS)
    pipx install semgrep
    curl -LsSf https://astral.sh/uv/install.sh | sh   (then this script uses uv)
EOF
    exit 1
  fi
}

if [[ "${1:-}" == "--all" ]]; then
  echo "▶ Code audit (report all findings)…"
  run_semgrep --config "$CONFIG" "$TARGET" --metrics=off || true
  exit 0
fi

echo "▶ Code audit (gate on ERROR severity)…"
set +e
run_semgrep --config "$CONFIG" "$TARGET" --severity ERROR --error --metrics=off
status=$?
set -e

if [[ $status -ne 0 ]]; then
  cat >&2 <<'EOF'

✖ Code-audit gate failed: ERROR-severity finding(s) above.
  Fix the issue, or if it is a verified false positive add an inline
  `// nosemgrep: <rule-id> -- <justification>` annotation.
EOF
  exit 1
fi

echo "✔ Code audit passed (no ERROR-severity findings)."
echo "  Tip: run 'scripts/security/audit-code.sh --all' to see advisory warnings."
