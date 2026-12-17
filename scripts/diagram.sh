#!/usr/bin/env bash
# Render one Archify diagram with all gates, then export light+dark SVG.
# Usage: bash scripts/diagram.sh <key> <diagramId> <type>    (e.g. 2-4 partition-strategies architecture)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ARCHIFY="${ARCHIFY_DIR:-/tmp/archify-src/archify/archify}"
KEY="$1"; ID="$2"; TYPE="$3"
SRC="$ROOT/diagrams-src/$KEY/$ID.$TYPE.json"
OUT="$ROOT/work/diagrams/$KEY"
[ -f "$SRC" ] || { echo "missing candidate: $SRC" >&2; exit 2; }
mkdir -p "$OUT"
RUN="$OUT/.runs/$ID-$(date +%s)"; mkdir -p "$RUN"
QUALITY="$(node -e 'const j=require(process.argv[1]);process.stdout.write((j.meta&&j.meta.quality_profile)||"showcase")' "$SRC")"
# Throttle: at most $DIAGRAM_SLOTS concurrent renders (each starts headless Chrome).
SLOTS="${DIAGRAM_SLOTS:-2}"; LOCKBASE="${TMPDIR:-/tmp}/sdfp-diagram-lock"
while :; do
  for i in $(seq 1 "$SLOTS"); do
    if mkdir "$LOCKBASE.$i" 2>/dev/null; then SLOT="$LOCKBASE.$i"; echo $$ > "$SLOT/pid"; break 2; fi
    # reclaim slot left by a dead process
    if [ -f "$LOCKBASE.$i/pid" ] && ! kill -0 "$(cat "$LOCKBASE.$i/pid" 2>/dev/null)" 2>/dev/null; then rm -rf "$LOCKBASE.$i"; fi
  done
  sleep 2
done
trap 'rm -rf "$SLOT"' EXIT
cd "$ROOT"
node "$ARCHIFY/bin/archify.mjs" finalize "$TYPE" "$SRC" "$OUT/$ID.html" --quality "$QUALITY" --out-dir "$RUN" --json > "$RUN/stdout.json" 2>"$RUN/stderr.txt" || {
  echo "FINALIZE FAILED for $KEY/$ID ($TYPE). Diagnostics:" >&2
  node -e 'try{const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.error(JSON.stringify({status:j.status,gates:j.gates,diagnostics:j.diagnostics,summary:j.evidence&&j.evidence.summaryReceipt,hints:j.visualReviewRecommendation||j.layoutReviewRecommendation},null,1))}catch(e){console.error(require("fs").readFileSync(process.argv[1],"utf8"))}' "$RUN/stdout.json"
  tail -20 "$RUN/stderr.txt" >&2; exit 1; }
rm -f "$OUT/$ID.light.svg" "$OUT/$ID.dark.svg"
node "$ARCHIFY/bin/export-svg.mjs" "$OUT/$ID.html" "$OUT/$ID.light.svg" light >/dev/null
node "$ARCHIFY/bin/export-svg.mjs" "$OUT/$ID.html" "$OUT/$ID.dark.svg" dark >/dev/null
node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const r=j.visualReviewRecommendation||j.layoutReviewRecommendation;console.log("OK",process.argv[2],r?("advisory: "+JSON.stringify(r).slice(0,400)):"")' "$RUN/stdout.json" "$KEY/$ID"
