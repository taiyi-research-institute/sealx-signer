#!/usr/bin/env bash
# SealX signer — shared helpers for the security gates.
# Sourced by the git hooks and CI scripts. Keep this POSIX-ish / bash-safe.
set -euo pipefail

# Absolute path to the repo root, regardless of where the hook is invoked from.
REPO_ROOT="$(git rev-parse --show-toplevel)"
export REPO_ROOT

# Resolve gitleaks without silently skipping when missing.
ensure_gitleaks() {
    if ! command -v gitleaks >/dev/null 2>&1; then
        cat >&2 <<'EOF'
✖ gitleaks is required for secret scanning but was not found on PATH.
  Install it:
    macOS:  brew install gitleaks
    Linux:  https://github.com/gitleaks/gitleaks/releases (or your package manager)
EOF
        return 1
    fi
}

# Run gitleaks and print a human-readable, redacted summary on failure.
#   gitleaks_run_history          -> scan the full git history
#   gitleaks_run_staged           -> scan only what is staged for commit
#   gitleaks_run_dir              -> scan the working tree
gitleaks_common_args=(--redact --no-banner --log-level error --exit-code 1)

gitleaks_run_history() {
    ensure_gitleaks || return 1
    gitleaks git "$REPO_ROOT" "${gitleaks_common_args[@]}"
}

gitleaks_run_staged() {
    ensure_gitleaks || return 1
    gitleaks git --staged --pre-commit "${gitleaks_common_args[@]}"
}

gitleaks_run_dir() {
    ensure_gitleaks || return 1
    gitleaks dir "$REPO_ROOT" "${gitleaks_common_args[@]}"
}

# Print a consistent "blocked" banner for any failing gate.
gate_blocked() {
    local gate="$1" hint="$2"
    cat >&2 <<EOF

✖ Security gate failed: ${gate}
  ${hint}
  Bypass (emergency, audited): git commit/push --no-verify
EOF
}
