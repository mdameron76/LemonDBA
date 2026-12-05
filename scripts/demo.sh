#!/usr/bin/env bash
# LemonDBA demo helper (Linux / macOS / WSL / Git Bash).
#
#   ./scripts/demo.sh up               build and start API, web UI and the synthetic database
#   ./scripts/demo.sh blocking-start   Scenario A: start live lock blocking
#   ./scripts/demo.sh investigate      investigate it and print the report
#   ./scripts/demo.sh blocking-stop    reset Scenario A (data is left unchanged)
#   ./scripts/demo.sh status
#   ./scripts/demo.sh down             stop; "reset" also deletes the demo volumes
set -euo pipefail
cd "$(dirname "$0")/.."

API_PORT="${LEMONDBA_API_PORT:-8400}"
WEB_PORT="${LEMONDBA_WEB_PORT:-8410}"
API="http://127.0.0.1:${API_PORT}/api/v1"
QUESTION="${2:-Checkout is hanging. What is blocking it?}"

# Extract the first "<key>":"<value>" from JSON without requiring jq.
field() { sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p" | head -n 1; }

case "${1:-status}" in
  up)
    docker compose up -d --build
    echo "Web UI  http://127.0.0.1:${WEB_PORT}"
    echo "API     ${API}  (docs: http://127.0.0.1:${API_PORT}/api/docs)"
    ;;
  down) docker compose --profile scenarios down ;;
  reset) docker compose --profile scenarios down -v ;;
  status)
    docker compose --profile scenarios ps
    if runtime="$(curl -fsS "${API}/runtime" 2>/dev/null)"; then
      model="$(printf '%s' "$runtime" | field active_model)"
      if [ -n "$model" ]; then
        echo "Inference: model ${model}"
      else
        echo "Inference: unavailable ($(printf '%s' "$runtime" | field unavailable_reason))"
        echo "Deterministic diagnostics still work. See docs/lemonade.md."
      fi
    else
      echo "API is not reachable."
    fi
    ;;
  blocking-start)
    docker compose --profile scenarios up -d --build scenario-blocking
    echo "Scenario A is running: one session holds a row lock, two sessions wait."
    ;;
  blocking-stop)
    docker compose --profile scenarios rm -sf scenario-blocking
    echo "Scenario A stopped. Its transaction was rolled back; no data changed."
    ;;
  investigate)
    target="$(curl -fsS "${API}/targets" | tr '{' '\n' | grep '"is_demo":true' | field id)"
    [ -n "$target" ] || { echo "The demo database is not registered. Run: ./scripts/demo.sh up" >&2; exit 1; }
    body="$(printf '{"target_id":"%s","question":"%s"}' "$target" "${QUESTION//\"/\\\"}")"
    id="$(curl -fsS -X POST "${API}/investigations" -H 'Content-Type: application/json' -d "$body" | field id)"
    echo "Investigation ${id} started. Live view: http://127.0.0.1:${WEB_PORT}/investigations/${id}"
    while :; do
      sleep 2
      status="$(curl -fsS "${API}/investigations/${id}" | field status)"
      echo "  ${status}"
      case "$status" in created | running) ;; *) break ;; esac
    done
    curl -fsS "${API}/investigations/${id}/report?format=markdown"
    ;;
  *)
    echo "usage: $0 {up|down|reset|status|blocking-start|blocking-stop|investigate [question]}" >&2
    exit 2
    ;;
esac
