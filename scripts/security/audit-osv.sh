#!/usr/bin/env bash
# Dependency vulnerability audit via osv-scanner (OSV.dev).
#
# Complements the npm-audit gate: `npm audit` in extension/ does NOT see the
# linked packages/sealx-core/-message/-sdk runtime deps (they resolve to
# symlinks). `pnpm-lock.yaml` is the workspace lock that governs those, so osv
# scanning it closes that blind spot and adds the OSV.dev database on top.
#
# Gate: HIGH/CRITICAL advisories block. The workspace is expected to be clean of
# HIGH/CRITICAL (runtime *and* dev-tooling deps are overridden to patched versions
# in root package.json "pnpm.overrides"); anything that reappears is a real
# regression to fix or explicitly waive via .osv-scanner.toml.
#
# Fail-closed: a missing osv-scanner or unparseable output BLOCKS (unlike cregis,
# which skips). Usage: scripts/security/audit-osv.sh [--all]
set -euo pipefail

REPO_ROOT="$(git rev-parse --show-toplevel)"
cd "$REPO_ROOT"
# shellcheck source=./lib.sh
source "$REPO_ROOT/scripts/security/lib.sh"

LOCK="$REPO_ROOT/pnpm-lock.yaml"
CONFIG_ARGS=()
[[ -f "$REPO_ROOT/.osv-scanner.toml" ]] && CONFIG_ARGS=(--config="$REPO_ROOT/.osv-scanner.toml")

if ! command -v osv-scanner >/dev/null 2>&1; then
    cat >&2 <<'EOF'
✖ osv-scanner is required for the dependency (OSV) gate but was not found.
  Install: brew install osv-scanner   (or https://github.com/google/osv-scanner)
EOF
    exit 1
fi
[[ -f "$LOCK" ]] || { echo "✖ $LOCK missing — run 'pnpm install --lockfile-only' and commit it." >&2; exit 1; }

# Fail closed if the lock is stale: the scan is only meaningful when pnpm-lock.yaml
# matches the workspace manifests. A non-frozen regen would silently change it.
if command -v pnpm >/dev/null 2>&1; then
    if ! pnpm install --lockfile-only --frozen-lockfile >/dev/null 2>&1; then
        echo "✖ pnpm-lock.yaml is out of date with the workspace manifests. Run 'pnpm install --lockfile-only' and commit it." >&2
        exit 1
    fi
fi

echo "▶ OSV dependency audit (pnpm workspace, HIGH/CRITICAL gate)…"
json="$(run_with_timeout "$GATE_TIMEOUT" osv-scanner scan --lockfile="$LOCK" "${CONFIG_ARGS[@]}" --format json 2>/dev/null || true)"
if [[ -z "$json" ]]; then
    echo "✖ osv-scanner produced no output (network/parse failure) — failing closed." >&2
    exit 1
fi

# Summarize HIGH/CRITICAL findings; --all prints the full breakdown.
printf '%s' "$json" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  let j; try { j = JSON.parse(s); } catch { console.error("✖ osv JSON parse failed"); process.exit(2); }
  const all=[];
  for (const r of (j.results||[])) for (const p of (r.packages||[])) for (const v of (p.vulnerabilities||[])) {
    const sev=((v.database_specific?.severity)||v.severity||"").toLowerCase();
    all.push({name:p.package?.name, ver:p.package?.version, id:v.id, sev});
  }
  const hc=all.filter(x=>x.sev==="high"||x.sev==="critical");
  const wantAll=process.argv[1]==="all";
  if (wantAll){console.log(`total advisories: ${all.length}, high/critical: ${hc.length}`);
    for(const x of all) console.log(`  ${x.sev||"?"}\t${x.name}@${x.ver}\t${x.id}`);}
  if (hc.length){
    console.error(`\n✖ OSV gate: ${hc.length} HIGH/CRITICAL advisories:`);
    for(const x of hc) console.error(`  ${x.sev}\t${x.name}@${x.ver}\t${x.id}`);
    console.error(`\n  Fix (bump the dep / add a root "pnpm.overrides" entry), or waive a verified FP in .osv-scanner.toml.`);
    process.exit(1);
  }
  console.log("✔ OSV dependency audit passed (no HIGH/CRITICAL advisories).");
});
' "$([[ "${1:-}" == "--all" ]] && echo all || echo gate)"
