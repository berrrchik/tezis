#!/usr/bin/env bash
# Откат на предыдущий образ. Volume не удаляется.
set -euo pipefail
cd "$(dirname "$0")/.."

PREVIOUS="${1:-}"
if [ -z "$PREVIOUS" ]; then
  echo "Использование: ./deploy/rollback.sh <image-tag>" >&2
  exit 1
fi

echo "== откат на tezis-app:$PREVIOUS =="
IMAGE_TAG="$PREVIOUS" docker compose up -d
curl -fsS http://127.0.0.1:8080/api/health
echo
echo "OK: откат на $PREVIOUS, volume tezis_data не тронут"
