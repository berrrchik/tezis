# Runbook: деплой на VPS

Сервер: Ubuntu 24.04, Docker + Compose, общий Caddy `edge-caddy-1`
(`/srv/edge`, сеть `edge_proxy`). Наш каталог `/srv/tezis`.

## Что где

- `/srv/tezis` — git-клон (владелец `deploy-tezis`), read-only deploy-ключ
  GitHub `~deploy-tezis/.ssh/tezis_github`.
- `/srv/tezis/.env.production` — права 600, ключ модели. В Git не попадает.
- `/usr/local/sbin/tezis-deploy` — root-owned скрипт деплоя.
- `/etc/sudoers.d/tezis-deploy` — `deploy-tezis` может запускать только
  `/usr/local/sbin/tezis-deploy` без пароля.
- CI-ключ в `~deploy-tezis/.ssh/authorized_keys`:
  `command="sudo -n /usr/local/sbin/tezis-deploy",restrict ...`.
- `/srv/edge/sites/tezis.caddy` — site-файл Caddy.
- `/srv/tezis/.env` — только `GRAFANA_ADMIN_PASSWORD` и `GF_SERVER_ROOT_URL`
  для compose-интерполяции Grafana (600, в Git не попадает).
- `/data/requests.jsonl` и `/data/ops.json` в volume `tezis_data` — журнал
  запросов и лента сводок/алертов.
- `observability/` — `prometheus.yml`, `rules.yml`, provisioning и дашборд
  Grafana; монтируются в контейнеры из `/srv/tezis/observability`.

## Первичная настройка (root)

```bash
# 1. root-скрипт
install -o root -g root -m 755 /srv/tezis/deploy/root-tezis-deploy.sh \
  /usr/local/sbin/tezis-deploy

# 2. sudoers: только одна команда
printf '%s\n' 'deploy-tezis ALL=(root) NOPASSWD: /usr/local/sbin/tezis-deploy' \
  > /tmp/tezis-sudoers
visudo -cf /tmp/tezis-sudoers
install -o root -g root -m 440 /tmp/tezis-sudoers /etc/sudoers.d/tezis-deploy
rm -f /tmp/tezis-sudoers

# 3. site-файл Caddy
install -o deploy -g deploy -m 644 /srv/tezis/deploy/tezis.caddy \
  /srv/edge/sites/tezis.caddy
docker exec edge-caddy-1 caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
docker kill --signal=SIGUSR1 edge-caddy-1
```

## GitHub Secrets

`VPS_HOST`, `VPS_USER=deploy-tezis`, `VPS_PORT=22`, `VPS_SSH_KEY` — приватный
ключ CI, публичная часть которого лежит в `authorized_keys` с `command=`.

## Автодеплой

Push в `main` → GitHub Actions → SSH с CI-ключом → forced command →
`sudo -n /usr/local/sbin/tezis-deploy`:

1. `git fetch` + `reset --hard origin/main` от `deploy-tezis`;
2. `IMAGE_TAG=<sha>` сборка и `up -d`;
3. ожидание `healthy` у `tezis-app-1`;
4. при провале — откат на предыдущий тег из `.last-image`.

## Обновить root-скрипт

Копия в `/usr/local/sbin` не обновляется сама (это защита от подмены кода
непривилегированным пользователем). После изменения
`deploy/root-tezis-deploy.sh` в репозитории:

```bash
install -o root -g root -m 755 /srv/tezis/deploy/root-tezis-deploy.sh \
  /usr/local/sbin/tezis-deploy
```

## Откат

```bash
cd /srv/tezis
IMAGE_TAG=<previous-sha> docker compose up -d
```

Volume `tezis_data` не удаляется.

## Бэкап и перенос библиотеки

CLI работает с volume `tezis_data` из контейнера, файлы не нужно копировать
внутрь:

```bash
cd /srv/tezis
docker compose exec -T app node apps/api/dist/library-cli.js export - > tezis-library.json
# импорт с заменой текущей библиотеки (сначала спросит подтверждение, если запустить из терминала)
docker compose exec -T app node apps/api/dist/library-cli.js import - < tezis-library.json
# полный сброс (спросит подтверждение; --yes — без вопроса)
docker compose exec app node apps/api/dist/library-cli.js reset
```

Перед импортом с заменой и перед сбросом автоматически создаётся бэкап в
`/data/backups/library-backup-<время>.json` (volume `tezis_data`); сервер
подхватывает изменения без перезапуска. Подробнее — раздел «Библиотека:
экспорт, импорт и сброс» в корневом `README.md`.

## Мониторинг

Сервисы `prometheus` и `grafana` описаны в `compose.yaml` и поднимаются тем же
`docker compose up -d`, что и `app`; порты слушают только `127.0.0.1:9090` и
`127.0.0.1:3000`. Grafana отдаётся через приложение по `/grafana/`
(`GRAFANA_URL=http://grafana:3000`), анонимный Viewer; вход в админку отключён
формой (`GF_AUTH_DISABLE_LOGIN_FORM=true`), пароль admin — из `.env`.

Проверка с сервера (порт наружу не публикуется):

```bash
curl -fsS http://127.0.0.1:9090/-/ready
curl -fsS 'http://127.0.0.1:9090/api/v1/targets' | python3 -m json.tool | head
curl -fsS 'http://127.0.0.1:9090/api/v1/rules' | python3 -m json.tool | head
curl -fsS http://127.0.0.1:3000/api/health
curl -fsS https://<domain>/grafana/api/health
```

Метрики модели: `tezis_model_calls_total`, `tezis_model_tokens_total{type}`,
`tezis_model_cost_usd_total`, `tezis_model_latency_seconds`,
`tezis_model_retries_total`, `tezis_tool_calls_total`,
`tezis_requests_total`, `tezis_daily_cost_usd`, `tezis_daily_budget_usd`,
`tezis_recent_errors` (окно 2 мин), `tezis_recent_requests`,
`tezis_cache_hits_total{route}`, `tezis_cache_misses_total{route}`,
`tezis_model_queue_depth`, `tezis_model_active_calls`,
`tezis_model_queue_wait_seconds`, `tezis_queue_rejected_total{reason}`,
`tezis_model_tier_calls_total{route,model,tier,status}`,
`tezis_limit_rejections_total{reason}`.

Настройка env на сервере:

```env
DAILY_PAID_LIMIT=5
USER_DAILY_LIMIT=10
CHEAP_MAX_CHARS=700
CHEAP_SERVICE_TIER=flex
MODEL_MAX_CONCURRENT=2
MODEL_MAX_QUEUE=2
MODEL_QUEUE_TIMEOUT_MS=15000
MODEL_TIMEOUT_MS=25000
MODEL_MAX_RETRIES=1
MODEL_RETRY_DELAY_MS=250
ASSISTANT_CACHE_TTL_MS=300000
OPS_CACHE_TTL_MS=60000
OPS_DAILY_BUDGET_USD=0.50
OPS_REPORT_PERIOD_MIN=60
OPS_REPORT_INTERVAL_MIN=60
OPS_ALERT_POLL_SEC=10
OPS_ALERT_COOLDOWN_MIN=30
```

и отдельный `/srv/tezis/.env` (600):

```env
GRAFANA_ADMIN_PASSWORD=...
GF_SERVER_ROOT_URL=https://<domain>/grafana/
```

После правки env применить без пересборки образа:
`sudo -n /usr/local/sbin/tezis-deploy` (скрипт делает `up -d` и пересоздаёт
`tezis-app-1` при изменении env). При изменении правил/конфига Prometheus
поднять метку `tezis.config-rev` в `compose.yaml`, чтобы контейнер
пересоздался и перечитал правила; дашборд Grafana подхватывается провайдером
в течение 30 секунд.

## Проверка

```bash
curl -fsS https://<domain>/api/health
curl -fsS https://<domain>/api/library/map
curl -fsS 'https://<domain>/api/library/map/path?from=<id>&to=<id>'

curl -fsS -X POST -H 'Content-Type: application/json' \
  -d '{"text":"..."}' https://<domain>/api/brief
```

## Ребут

`tezis-app-1` и остальные app-контейнеры поднимаются сами
(`restart: unless-stopped`). Общий `edge-caddy-1` после ребута может
остаться в `Exited (0)`; тогда:

```bash
docker start edge-caddy-1
```
