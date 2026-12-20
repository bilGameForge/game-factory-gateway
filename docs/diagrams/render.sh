#!/usr/bin/env bash
# Render the diagrams-as-code figures. Usage: render.sh [dir|script] [--lint]
# Locates the library through $DIAGRAMS_AS_CODE (a checkout) or an installed diagrams_as_code package.
set -euo pipefail
export PYTHONDONTWRITEBYTECODE=1
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
target="$here"; lint=0
for a in "$@"; do case "$a" in --lint) lint=1 ;; *) target="$a" ;; esac; done
if [ -n "${DIAGRAMS_AS_CODE:-}" ]; then
  dac=(uv run --project "$DIAGRAMS_AS_CODE" diagrams-as-code)
elif command -v diagrams-as-code >/dev/null 2>&1; then
  dac=(diagrams-as-code)
else
  echo "set DIAGRAMS_AS_CODE to a checkout of https://github.com/bsommers/diagrams-as-code or install the package" >&2; exit 2
fi
scripts=()
if [ -d "$target" ]; then
  while IFS= read -r f; do scripts+=("$f"); done < <(find "$target" -name '[0-9][0-9]_*.py' | sort)
else scripts=("$target"); fi
status=0
for s in "${scripts[@]}"; do
  d="$(cd "$(dirname "$s")" && pwd)"; s="$d/$(basename "$s")"
  if [ "$lint" = 1 ]; then "${dac[@]}" lint "$s" || status=1
  else "${dac[@]}" render "$s" --out "$d" --format svg,png; fi
done
exit $status
