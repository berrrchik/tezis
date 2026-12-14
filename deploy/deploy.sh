#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

if [ ! -f .env.production ]; then
  echo "STOP: нет .env.production" >&2
  exit 1
fi

SHA="${IMAGE_TAG:-$(git rev-parse --short=12 HEAD 2>/dev/null || echo manual-$(date +%Y%m%d%H%M))}"
export IMAGE_TAG="$SHA"

echo "== сборка tezis-app:$SHA =="
docker compose build

echo "== запуск =="
docker compose up -d

echo "== health =="
for i in $(seq 1 20); do
  if curl -fsS http://127.0.0.1:8080/api/health >/tmp/tezis-health.json 2>/dev/null; then
    cat /tmp/tezis-health.json
    echo
    echo "OK: tezis-app:$SHA"
    exit 0
  fi
  sleep 2
done

echo "STOP: health не ответил за 40 секунд" >&2
docker compose ps >&2 || true
docker compose logs --tail=50 >&2 || true
exit 1
