#!/usr/bin/env bash
# SealX signer — shared helpers for the security gates.
# Sourced by the git hooks and CI scripts. Keep this POSIX-ish / bash-safe.
set -euo pipefail

# Absolute path to the repo root, regardless of where the hook is invoked from.
REPO_ROOT="$(git rev-parse --show-toplevel)"
export REPO_ROOT

# Pinned tool versions (kept in sync with .github/workflows/security.yml).
GITLEAKS_VERSION="${GITLEAKS_VERSION:-8.30.1}"
SEMGREP_VERSION="${SEMGREP_VERSION:-1.182.0}"
export GITLEAKS_VERSION SEMGREP_VERSION

# Per-gate wall-clock budget (seconds). A hung network call (npm audit, semgrep
# resolution) must not hang a push forever. Callers treat any non-zero as blocked.
GATE_TIMEOUT="${GATE_TIMEOUT:-300}"

# Run a command with a portable timeout. Prefers coreutils `timeout`/`gtimeout`;
# falls back to perl's alarm (always present on macOS) since stock macOS has no
# `timeout`. Returns the command's exit code, or a timeout code (124/142).
run_with_timeout() {
    local secs="$1"; shift
    if command -v timeout >/dev/null 2>&1; then
        timeout "$secs" "$@"; return $?
    fi
    if command -v gtimeout >/dev/null 2>&1; then
        gtimeout "$secs" "$@"; return $?
    fi
    perl -e 'alarm shift; exec @ARGV' "$secs" "$@"; return $?
}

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
# --config is passed explicitly so policy never depends on cwd/auto-discovery.
GITLEAKS_CONFIG="${GITLEAKS_CONFIG:-$REPO_ROOT/.gitleaks.toml}"
gitleaks_common_args=(--config "$GITLEAKS_CONFIG" --redact --no-banner --log-level error --exit-code 1)

gitleaks_run_history() {
    ensure_gitleaks || return 1
    run_with_timeout "$GATE_TIMEOUT" gitleaks git "$REPO_ROOT" "${gitleaks_common_args[@]}"
}

gitleaks_run_staged() {
    ensure_gitleaks || return 1
    run_with_timeout "$GATE_TIMEOUT" gitleaks git --staged --pre-commit "${gitleaks_common_args[@]}"
}

gitleaks_run_dir() {
    ensure_gitleaks || return 1
    run_with_timeout "$GATE_TIMEOUT" gitleaks dir "$REPO_ROOT" "${gitleaks_common_args[@]}"
}

# Block staging of key material by file name and by PEM private-key body.
# Public certs (*.crt/*.cer/*.pub) are allowed by name; a real private-key PEM
# header is authoritative regardless of extension.
check_forbidden_files() {
    local blocked=0 f

    # 1) Forbidden file names among staged adds/copies/modifies.
    while IFS= read -r f; do
        [ -z "$f" ] && continue
        case "$f" in
            *.pem|*.key|*.p12|*.pfx|*.keystore|*.jks|id_rsa*|id_ecdsa*|id_ed25519*)
                # *.crt/*.cer/*.pub are never matched above, but a *.key that is
                # clearly public would still be blocked — that is intentional.
                echo "  ✖ forbidden file: $f" >&2
                blocked=1
                ;;
        esac
    done < <(git -C "$REPO_ROOT" diff --cached --name-only --diff-filter=ACM)

    # 2) Private-key PEM body in any staged text file.
    while IFS= read -r f; do
        [ -z "$f" ] && continue
        if git -C "$REPO_ROOT" show ":$f" 2>/dev/null \
            | grep -aIq -- '-----BEGIN \(RSA \|EC \|DSA \|OPENSSH \|ENCRYPTED \)\?PRIVATE KEY-----'; then
            echo "  ✖ private key material in: $f" >&2
            blocked=1
        fi
    done < <(git -C "$REPO_ROOT" diff --cached --name-only --diff-filter=ACM)

    return "$blocked"
}

# Assert the repo-managed hooks are actually wired (core.hooksPath=.githooks and
# both hooks executable). Returns 0 when healthy, else prints the fix and returns 1.
verify_hooks_installed() {
    local hp; hp="$(git -C "$REPO_ROOT" config --get core.hooksPath || true)"
    if [[ "$hp" != ".githooks" ]]; then
        echo "✖ git hooks are NOT installed (core.hooksPath='${hp:-<unset>}'). Run: bash scripts/security/install-hooks.sh" >&2
        return 1
    fi
    local h
    for h in pre-commit pre-push; do
        if [[ ! -x "$REPO_ROOT/.githooks/$h" ]]; then
            echo "✖ hook not executable: .githooks/$h. Run: bash scripts/security/install-hooks.sh" >&2
            return 1
        fi
    done
    return 0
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
