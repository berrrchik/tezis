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

## Проверка

```bash
curl -fsS https://tezis.example.com/api/health
curl -fsS -X POST -H 'Content-Type: application/json' \
  -d '{"text":"..."}' https://tezis.example.com/api/brief
```

## Ребут

`tezis-app-1` и остальные app-контейнеры поднимаются сами
(`restart: unless-stopped`). Общий `edge-caddy-1` после ребута может
остаться в `Exited (0)`; тогда:

```bash
docker start edge-caddy-1
```
