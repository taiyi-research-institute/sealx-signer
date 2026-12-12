#!/usr/bin/env bash
# Code audit (Semgrep) for the extension AND the symlinked package sources.
#
# Scans extension/src + packages/*/src (sealx-core/sealx-message/sealx-sdk), which
# are bundled into the extension — so the crypto/messaging code is actually
# covered, not just the app shell.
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
# Scan the extension AND the symlinked package sources (sealx-core/sealx-message/
# sealx-sdk) — they are bundled into the extension and hold the crypto/messaging.
TARGETS=( "$REPO_ROOT/extension/src" )
for p in "$REPO_ROOT"/packages/*/src; do
  [[ -d "$p" ]] && TARGETS+=( "$p" )
done
EXCLUDES=( --exclude '**/*.test.*' --exclude '**/node_modules/**' --exclude '**/dist/**' )

if [[ ! -f "$CONFIG" ]]; then
  echo "✖ .semgrep.yml not found at repo root." >&2
  exit 1
fi

# Source shared helpers for run_with_timeout / GATE_TIMEOUT (fail-open to defaults).
# shellcheck source=./lib.sh
source "$REPO_ROOT/scripts/security/lib.sh"

run_semgrep() {
  if command -v semgrep >/dev/null 2>&1; then
    semgrep "$@"
  elif command -v uv >/dev/null 2>&1; then
    # Pin a version that still ships Intel-macOS binaries (< 1.183.0).
    uv run --quiet --with "semgrep==${SEMGREP_VERSION:-1.182.0}" semgrep "$@"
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

# Wrap semgrep resolution with the portable timeout; the real argv is passed as
# positional args so no shell quoting of the target list is needed.
run_semgrep_gate() {
  if command -v semgrep >/dev/null 2>&1; then
    run_with_timeout "$GATE_TIMEOUT" semgrep --config "$CONFIG" "${TARGETS[@]}" "${EXCLUDES[@]}" --severity ERROR --error --metrics=off
  elif command -v uv >/dev/null 2>&1; then
    run_with_timeout "$GATE_TIMEOUT" uv run --quiet --with "semgrep==${SEMGREP_VERSION:-1.182.0}" semgrep --config "$CONFIG" "${TARGETS[@]}" "${EXCLUDES[@]}" --severity ERROR --error --metrics=off
  else
    return 127
  fi
}

if [[ "${1:-}" == "--all" ]]; then
  echo "▶ Code audit (report all findings)…"
  run_semgrep --config "$CONFIG" "${TARGETS[@]}" "${EXCLUDES[@]}" --metrics=off || true
  exit 0
fi

echo "▶ Code audit (gate on ERROR severity)…"
set +e
run_semgrep_gate
status=$?
set -e

if [[ $status -eq 127 ]]; then
  cat >&2 <<'EOF'
✖ Semgrep is required for the code-audit gate but was not found.
  Install one of: brew install semgrep | pipx install semgrep | (install uv)
EOF
  exit 1
fi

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
