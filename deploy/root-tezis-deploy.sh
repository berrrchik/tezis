#!/usr/bin/env bash
# Root-owned deploy. Запускается только через sudo из CI-ключа с command=.
# Не даёт shell: ключ может лишь вызвать этот скрипт.
set -euo pipefail

APP_DIR=/srv/tezis
SERVICE_USER=deploy-tezis
LOG=/var/log/tezis-deploy.log

exec 9>/run/tezis-deploy.lock
if ! flock -n 9; then
  echo "deploy уже идёт" >&2
  exit 0
fi

log() { printf '%s %s\n' "$(date -Is)" "$*" | tee -a "$LOG"; }

cd "$APP_DIR"
test -f .env.production || { log "STOP: нет .env.production"; exit 1; }

PREV="$(cat .last-image 2>/dev/null || true)"

log "fetch origin"
runuser -u "$SERVICE_USER" -- git -C "$APP_DIR" fetch -q origin
runuser -u "$SERVICE_USER" -- git -C "$APP_DIR" reset -q --hard origin/main

SHA="$(runuser -u "$SERVICE_USER" -- git -C "$APP_DIR" rev-parse --short=12 HEAD)"
echo "$SHA" > .last-image
log "deploy $SHA (previous=${PREV:-none})"

export IMAGE_TAG="$SHA"
docker compose build
docker compose up -d

health_ok() {
  [ "$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' tezis-app-1 2>/dev/null)" = "healthy" ]
}

for _ in $(seq 1 30); do
  if health_ok; then
    log "OK: $SHA"
    exit 0
  fi
  sleep 2
done

log "FAIL: health не ответил, откат на ${PREV:-none}"
docker compose ps >>"$LOG" 2>&1 || true
docker compose logs --tail=80 >>"$LOG" 2>&1 || true
if [ -n "$PREV" ]; then
  IMAGE_TAG="$PREV" docker compose up -d
  sleep 5
  if health_ok; then
    log "ROLLED BACK: $PREV"
  else
    log "ROLLBACK FAILED"
  fi
fi
exit 1
