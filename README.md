# Тезис

Демо-стенд: адрес не публикуется.  
Репозиторий: <https://github.com/berrrchik/tezis>  
Runbook: [`deploy/RUNBOOK.md`](deploy/RUNBOOK.md)

AI-конспект текста: резюме, три тезиса и три действия. Одна монорепа, один
контракт, веб и iOS. Плюс мониторинг Prometheus/Grafana и агент-наблюдатель
с вопросами о состоянии сервиса и сводками в Telegram.

```text
apps/api      Node 24 + TypeScript, /api/brief, /api/assistant/*, /api/ops/*,
              /metrics, /grafana/* reverse proxy, статика веба
apps/web      TypeScript + Vite
apps/mobile   SwiftUI, .app для симулятора
packages/contracts  contract.json + TS-типы
scripts       generate.mjs → Swift-модели из того же контракта
observability Prometheus scrape/rules, Grafana datasource и дашборд
deploy        Dockerfile, compose, Caddy, deploy/rollback
.github       автодеплой по push в main
```

## Контракт

`packages/contracts/contract.json` — единственный источник. Из него:

- `packages/contracts/src/index.ts` — TS-типы и валидация для API и веба;
- `apps/mobile/Tezis/Contracts.swift` — Codable-модели для iOS;
- `apps/web/public/contract.json` — копия для проверки.

```bash
npm run generate   # идемпотентно
```

## Локально

```bash
npm install
npm run generate
npm run build
MOCK_AI=1 DATA_DIR=/tmp/tezis-data npm start
# http://127.0.0.1:8080
```

`MOCK_AI=1` не ходит в модель: нужен для тестов и UI. Реальный вызов —
`MOCK_AI=0` и `OPENAI_API_KEY` в окружении.

Тесты:

```bash
npm test
```

## API

```http
GET  /api/health
POST /api/brief  {"text": "..."}
POST /api/assistant/chat     {"message": "...", "conversation_id": "..."}
POST /api/assistant/confirm  {"pending_id": "...", "approve": true}
GET  /metrics
GET  /api/ops/summary?minutes=60
GET  /api/ops/reports?limit=20
GET  /api/ops/requests?minutes=60&sort=cost|duration|recent&only_errors=1
POST /api/ops/ask            {"question": "..."}   # общий дневной лимит платных вызовов
```

Ответ: `id`, `title`, `summary`, `bullets[3]`, `actions[3]`, `model`,
`cached`. Ограничения: 200–6000 символов, 5 запросов в минуту на IP,
кэш по SHA-256 в `/data/cache.json`. Каждый конспект сохраняется в
`/data/library.json` — библиотеку помощника.

## Помощник

AI-помощник внутри сервиса работает с библиотекой через инструменты
`search_briefs` (RAG: эмбеддинги + лексический поиск), `list_briefs`,
`count_briefs`, `get_brief`, `create_brief`, `update_brief`, `delete_brief`.
Модель сама выбирает инструмент и аргументы, бэкенд выполняет вызов и
возвращает результат модели.

Изменяющие инструменты не выполняются сразу: сервер возвращает preview и
`pending_id`, пользователь подтверждает или отменяет действие в вебе или iOS.
Подтверждение живёт 5 минут; отмена и просрочка ничего не меняют.

## Мониторинг и наблюдатель

`compose.yaml` поднимает рядом с `app` контейнеры `prometheus`
(`prom/prometheus:v2.55.1`, только `127.0.0.1:9090`) и `grafana`
(`grafana/grafana-oss:11.4.0`, только `127.0.0.1:3000`). Приложение отдаёт
`/metrics` внутри сети `monitoring`, а Grafana доступна через тот же домен по
пути `/grafana/` (reverse proxy в `apps/api`). Prometheus скрейпит
`app:8080/metrics` каждые 10 секунд, правила алертов — `observability/rules.yml`.

Что считается по каждому запросу: модель, вход/кэш/выход токенов, стоимость
USD, задержка, число вызовов модели, повторы (один повтор на 429/5xx/сеть),
инструменты и ошибки. Агрегаты идут в Prometheus и Grafana; детали — в
`/data/requests.jsonl`. Стоимость считается по прайсу OpenAI на 16.12.2026:
`gpt-6-luna` — $0.10 вход / $0.01 кэш / $0.50 выход за 1M токенов,
`text-embedding-3-small` — $0.02 за 1M; ставки переопределяются переменными
`OPENAI_*_USD_PER_MTOK`.

`/api/ops/summary`, `/api/ops/reports`, `/api/ops/requests` — публичное
read-only API мониторинга (без текстов вопросов и секретов). `/api/ops/ask`
запускает агента-наблюдателя (`gpt-6-luna`, инструменты `get_summary`,
`prom_query`, `list_requests`) и расходует общий дневной лимит платных
вызовов `DAILY_PAID_LIMIT`. Плановые сводки и алерты считает код без LLM и
отправляет в Telegram (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`), дублируя в
ленту `/api/ops/reports`; при сбое доставки в элементе видна ошибка.

Переменные сервера (`.env.production`, `.env` для compose-интерполяции
Grafana — только на сервере, 600): `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`,
`OPS_DAILY_BUDGET_USD` (по умолчанию 0.50), `OPS_REPORT_PERIOD_MIN`,
`OPS_REPORT_INTERVAL_MIN` (по умолчанию 60), `OPS_ALERT_POLL_SEC` (10),
`OPS_ALERT_COOLDOWN_MIN` (30), `GRAFANA_ADMIN_PASSWORD`,
`GF_SERVER_ROOT_URL`. В `.env.production.example` — заглушки.

Алерты Prometheus: `TezisErrorSpike` (`tezis_recent_errors >= 3` за 2 минуты),
`TezisBudgetExceeded` (`tezis_daily_cost_usd > tezis_daily_budget_usd`),
`TezisServiceDown` (`up{job="tezis-api"} == 0`), `TezisSlowRequests` (p95 > 10 с).
Watcher в приложении опрашивает `/api/v1/alerts` и шлёт firing-алерты в канал
с дедупликацией.

## iOS

```bash
./apps/mobile/build.sh
# API_BASE=http://127.0.0.1:8080 по умолчанию
API_BASE=https://your-domain.example ./apps/mobile/build.sh
```

Артефакт: `apps/mobile/build/Tezis.app`. Установка в симулятор:

```bash
xcrun simctl boot "iPhone 17 Pro"
xcrun simctl install booted apps/mobile/build/Tezis.app
xcrun simctl launch booted ru.quietdigital.tezis
```

`--demo` в аргументах запускает пример и сразу делает запрос.
Кнопка «Помощник» открывает чат с инструментами, RAG и подтверждением
изменений; `--assistant --assistant-count` запускает сценарий подсчёта.

## Деплой

Сервер: Ubuntu 24.04, Docker + Compose, общий Caddy `edge-caddy-1`,
внешняя сеть `edge_proxy`, каталог `/srv/tezis`.

Контейнер не публикует порт наружу: Caddy ходит на alias `tezis_app:8080`.
Volume `tezis_data` хранит кэш. Образ тегируется git SHA.

Секреты:

- сервер: `/srv/tezis/.env.production` (600), ключ модели;
- GitHub Secrets: `VPS_HOST`, `VPS_USER`, `VPS_PORT`, `VPS_SSH_KEY`.

`deploy/deploy.sh` собирает и перезапускает, `deploy/rollback.sh <tag>`
откатывает образ без удаления volume. Полная инструкция —
`deploy/RUNBOOK.md`.

## Ограничения

- Мобильный артефакт — `.app` для симулятора, не подписанный `.ipa`.
- Автодеплой требует, чтобы пользователь из `VPS_USER` мог запускать
  `sudo -n docker compose`; иначе push обновит файлы, но не контейнер.
- ATS разрешает HTTP только для локальной демонстрации; прод идёт по HTTPS.
- Кэш и журнал запросов — файлы, не база; для нескольких инстансов нужен
  общий store.
- Rate limit в памяти процесса, не распределённый.
- Prometheus и Grafana слушают только `127.0.0.1` VPS; Grafana отдаётся
  read-only через `/grafana/` (анонимный Viewer), Prometheus — только с
  сервера/через доступ к VPS.
- `/api/ops/ask` публичный, как и «Помощник», и ограничен общим дневным
  лимитом платных вызовов и частотой запросов с IP; тексты вопросов в журнал
  не пишутся.
- Журнал запросов хранит последние 5000 записей (ротация до 4000), дневной
  расход пересчитывается из него при старте; при очень большом трафике нужен
  внешний store.
- Точный `usage` токенов не пишется в внешний биллинг; стоимость считается по
  фактическим токенам ответа и ставкам из переменных окружения.
