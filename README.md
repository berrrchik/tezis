# Тезис

Self-hosted библиотека тезисов и связей: вставьте статью, отчёт или транскрипт —
получите резюме, три тезиса и три действия. Конспект остаётся в вашей
библиотеке, помощник отвечает по ней со ссылками на источники, а карта знаний
показывает темы, связи и маршруты между идеями.

Ваши тексты, API-ключ и библиотека остаются на вашем сервере. Один инстанс —
одна личная библиотека; аккаунты и подписки не нужны.

Репозиторий: <https://github.com/berrrchik/tezis>  
Runbook: [`deploy/RUNBOOK.md`](deploy/RUNBOOK.md)

## Что внутри

- **Конспект** — резюме, три тезиса и три действия из текста 200–6000 символов
  (`gpt-6-luna`).
- **Библиотека** — список конспектов, поиск, карта тем и связей, маршрут между
  конспектами.
- **Спросить библиотеку** — помощник с инструментами и RAG, ответы со ссылками
  на источники; изменения требуют подтверждения.
- **Веб и iOS** — один API и контракт.
- **Для владельца инстанса** — `/api/health`, метрики Prometheus, Grafana,
  API наблюдателя (`/api/ops/*`) и команды экспорта, импорта и сброса
  библиотеки. На главную страницу они не вынесены.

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

## Быстрый старт

Нужны Node.js 24+ и `OPENAI_API_KEY` для реальных ответов модели.

```bash
git clone https://github.com/berrrchik/tezis.git
cd tezis
npm install
npm run generate
npm run build
cp .env.production.example .env.production
# впишите OPENAI_API_KEY в .env.production
set -a && . ./.env.production && set +a
DATA_DIR=./data npm start
# http://127.0.0.1:8080
```

Для проверки интерфейса и тестов без ключа и сети:

```bash
MOCK_AI=1 DATA_DIR=/tmp/tezis-data npm start
```

Docker Compose, Caddy, HTTPS и автодеплой на VPS — в
[`deploy/RUNBOOK.md`](deploy/RUNBOOK.md).

## Стоимость и лимиты

Цены OpenAI на 18.12.2026, переопределяются переменными `OPENAI_*_USD_PER_MTOK`:

- `gpt-6-luna`: $0.10 вход / $0.01 кэш-вход / $0.50 выход за 1M токенов;
  Flex (короткие тексты до 700 символов): $0.05 / $0.005 / $0.25.
- `text-embedding-3-small`: $0.02 за 1M токенов.
- Ориентир для короткого конспекта в Flex — меньше $0.0001; точные суммы видны
  в `/api/ops/summary` и `/api/health`.

Лимиты по умолчанию (`.env.production.example`):

- `DAILY_PAID_LIMIT=5` — дневной лимит оплачиваемых запросов к API
  (`/api/brief`, `/api/assistant/chat`, `/api/ops/ask`): один запрос верхнего
  уровня занимает один слот, даже если помощник делает несколько шагов и
  вызовов инструментов; подтверждения и ответы из кэша слот не тратят. Лимит
  проверяется до старта модели и инструментов, поэтому запрос не обрывается
  посередине;
- `USER_DAILY_LIMIT=10` — дневной лимит на пользователя (хэш IP за UTC-сутки);
- `OPS_DAILY_BUDGET_USD=0.50` — жёсткий дневной бюджет сервиса;
- ответы из кэша бесплатны и лимиты не тратят.

## Контракт

`packages/contracts/contract.json` — единственный источник. Из него:

- `packages/contracts/src/index.ts` — TS-типы и валидация для API и веба;
- `apps/mobile/Tezis/Contracts.swift` — Codable-модели для iOS;
- `apps/web/public/contract.json` — копия для проверки.

```bash
npm run generate   # идемпотентно
```

## Mock-режим и тесты

`MOCK_AI=1` не ходит в модель: нужен для тестов и проверки интерфейса без
ключа. Реальный вызов — `MOCK_AI=0` и `OPENAI_API_KEY` в окружении.

```bash
MOCK_AI=1 DATA_DIR=/tmp/tezis-data npm start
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
POST /api/ops/ask            {"question": "..."}   # платный агент наблюдателя
GET  /api/library/map        # карта знаний: темы, связи, наблюдения
GET  /api/library/map/path?from=<id>&to=<id>  # маршрут между конспектами
```

Ответ: `id`, `title`, `summary`, `bullets[3]`, `actions[3]`, `model`,
`cached`. Ограничения: 200–6000 символов, 5 запросов в минуту на IP,
кэш по SHA-256 в `/data/cache.json`. Каждый конспект сохраняется в
`/data/library.json` — библиотеку помощника.

Ошибки и лимиты возвращаются JSON-объектом с `error` и `code`:

- `429 rate_limit` — больше 5 запросов в минуту с IP (есть `Retry-After`,
  `retry_after`, `reset_at`);
- `429 user_limit` — дневной лимит оплачиваемых запросов пользователя
  (`USER_DAILY_LIMIT`, по умолчанию 10; ключ — хэш IP за UTC-сутки, сырой IP
  не хранится; попадания в кэш бесплатны и лимит не тратят);
- `429 service_budget` — исчерпан жёсткий дневной бюджет сервиса
  (`OPS_DAILY_BUDGET_USD`, по умолчанию $0.50; проверяется перед каждым
  вызовом модели, кэш продолжает отвечать);
- `429 global_limit` — исчерпан дневной лимит оплачиваемых запросов
  `DAILY_PAID_LIMIT` (проверяется до вызова модели и инструментов; один запрос
  верхнего уровня = один слот, независимо от числа шагов помощника);
- `503 queue_full` / `queue_timeout` — очередь к модели заполнена или запрос
  слишком долго ждал (`MODEL_MAX_CONCURRENT=2`, `MODEL_MAX_QUEUE=2`,
  `MODEL_QUEUE_TIMEOUT_MS=15000`);
- `502` — ошибка модели/сети/авторизации (401/400 не повторяются);
- `504 model_timeout` — таймаут модели (`MODEL_TIMEOUT_MS=25000`), один повтор
  на 429/5xx/сеть/таймаут (`MODEL_MAX_RETRIES=1`).

Короткие `/api/brief` (до `CHEAP_MAX_CHARS=700` символов) идут через
`gpt-6-luna` с `service_tier: "flex"` (вдвое дешевле standard); при
недоступности flex запрос повторяется в standard. Повторные ответы
`/api/assistant/chat` без `conversation_id` и `/api/ops/ask` кэшируются в
`/data/response-cache.json` на `ASSISTANT_CACHE_TTL_MS` (5 мин) и
`OPS_CACHE_TTL_MS` (1 мин); ключ включает нормализованный текст, модель и
версию библиотеки (хэш её содержимого), ошибки и подтверждения не
кэшируются.

## Помощник

AI-помощник внутри сервиса работает с библиотекой через инструменты
`search_briefs` (RAG: эмбеддинги + лексический поиск), `list_briefs`,
`count_briefs`, `get_brief`, `create_brief`, `update_brief`, `delete_brief`.
Модель сама выбирает инструмент и аргументы, бэкенд выполняет вызов и
возвращает результат модели.

Изменяющие инструменты не выполняются сразу: сервер возвращает preview и
`pending_id`, пользователь подтверждает или отменяет действие в вебе или iOS.
Подтверждение живёт 5 минут; отмена и просрочка ничего не меняют.

## Карта знаний

Библиотека конспектов собирается в интерактивный граф: темы (кластеры),
связи между близкими конспектами, наблюдения («мост» между темами, сильная
пара, отдельная тема) и панель выбранного конспекта с резюме, ключевыми
словами и связанными записями. Всё считается локально из `/data/library.json`
без сети и без платных вызовов. Карта пересчитывается на каждый запрос и
после нового `/api/brief` в вебе обновляется сама.

**Гибридный режим.** Если у всех конспектов есть векторы RAG
(`text-embedding-3-small`), сходство считается как
`0.65 * cosine(эмбеддинги) + 0.35 * cosine(TF-IDF)`, темы — детерминированным
k-medoids по этой матрице, маршрут — Дейкстрой по ней же; метод
`hybrid-tfidf-embeddings/deterministic-layout`. Если хотя бы одного вектора
нет (или размерности различаются), карта честно работает в прежнем режиме
`tfidf-cosine/deterministic-layout` на общих словах. Проценты в интерфейсе —
гибридное сходство; общие слова на рёбрах остаются объяснимыми.

- `GET /api/library/map` — `{ok, method, stats, nodes, edges, clusters,
  insights}`; `stats` содержит `briefs, edges, clusters, isolated,
  embeddings_ready, embeddings_vectors, embeddings_total`; узлы с
  `id, title, summary, cluster, x, y, degree, keywords` (координаты в
  `[0,1]`), рёбра с `from, to, similarity, shared, same_cluster`; при пустой
  библиотеке — пустые списки; другой метод — 405.
- `GET /api/library/map/path?from=<id>&to=<id>` — маршрут по сильным связям
  (Дейкстра по гибридному сходству или TF-IDF в fallback-режиме):
  `{ok, found, from, to, nodes, edges:[{from,to,similarity,shared}], steps}`;
  совпавшие id дают маршрут из одного узла, отсутствие связи — `found:false`
  с текстом, неизвестный id — 404 `brief_not_found`, без параметров — 400.
- Веб: раздел «Библиотека» с вкладками «Список» и «Карта». Поиск по
  библиотеке фильтрует список и подсвечивает совпавшие конспекты на карте без
  запросов к модели; фильтр тем приглушает остальные; «Связать два конспекта»
  или «Путь отсюда» строит и подсвечивает маршрут; «Спросить библиотеку»
  подставляет вопрос в чат, но не отправляет его. Результат нового конспекта
  показывает «Сохранено в вашу библиотеку · связано с N конспектами» и кнопки
  «Открыть на карте» / «Спросить библиотеку». Есть состояния загрузки, пустой
  библиотеки, ошибки с кнопкой «Повторить» и обновление после нового конспекта.
- Карта read-only: не отдаёт векторы, промпты и секреты; библиотека в сервисе
  общая (как у помощника), авторизации нет. Внешние библиотеки графов не
  используются — SVG-рёбра и узлы-кнопки на существующих токенах дизайна.

## Библиотека: экспорт, импорт и сброс

Владелец инстанса может сохранить, перенести или очистить библиотеку без
ручного редактирования `/data/library.json`. Команды работают с `DATA_DIR`
(по умолчанию `./data`); запущенный сервер подхватывает изменения файла без
перезапуска. Перед заменой и сбросом автоматически создаётся бэкап в
`$DATA_DIR/backups/library-backup-<время>.json` в том же формате, что и экспорт.

Локально (после `npm run build`):

```bash
DATA_DIR=./data npm run --silent library -- export tezis-library.json
DATA_DIR=./data npm run --silent library -- import tezis-library.json --yes
DATA_DIR=./data npm run --silent library -- reset
```

В Docker (на сервере, без копирования файлов внутрь контейнера):

```bash
docker compose exec -T app node apps/api/dist/library-cli.js export - > tezis-library.json
docker compose exec -T app node apps/api/dist/library-cli.js import - --yes < tezis-library.json
docker compose exec app node apps/api/dist/library-cli.js reset
```

- `export [файл] [--force]`: JSON `{format:"tezis-library", version:1,
  exported_at, count, briefs}`; `export -` выводит чистый JSON в stdout;
  существующий файл перезаписывается только с `--force`.
- `import <файл|-> [--yes]`: проверяет JSON (id, поля, векторы, дубли id). В
  пустую библиотеку импортирует сразу; если конспекты уже есть, спрашивает
  подтверждение в терминале, а без TTY требует `--yes`. Перед заменой делает
  бэкап; импорт пустого списка дополнительно очищает кэш `/api/brief`.
- `reset [--yes]`: спрашивает подтверждение (`удалить`), делает бэкап, очищает
  `library.json` и кэш `/api/brief`, чтобы конспекты не вернулись из кэша после
  перезапуска. `--yes` пропускает вопрос для автоматизации.

## Для разработчика: мониторинг и наблюдатель

Этот раздел — для владельца инстанса; на главной странице «Тезиса» наблюдателя,
Grafana и health нет.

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
`OPENAI_*_USD_PER_MTOK`. С 17.12.2026 для Flex: `gpt-6-luna` — $0.05 вход /
$0.005 кэш-вход / $0.25 выход за 1M (`OPENAI_FLEX_*_USD_PER_MTOK`).

`/api/ops/summary`, `/api/ops/reports`, `/api/ops/requests` — read-only API
мониторинга (без текстов вопросов и секретов; на сервере можно закрыть
заголовком `OPS_TOKEN`). `/api/ops/ask` запускает агента-наблюдателя
(`gpt-6-luna`, инструменты `get_summary`, `prom_query`, `list_requests`) и
занимает один слот дневного лимита запросов `DAILY_PAID_LIMIT`. Плановые
сводки и алерты считает код без LLM и складывает в ленту `/api/ops/reports`
(и при необходимости отправляет webhook `OPS_WEBHOOK_URL`).

Переменные сервера (`.env.production`, `.env` для compose-интерполяции
Grafana — только на сервере, 600): `OPS_DAILY_BUDGET_USD` (по умолчанию 0.50),
`OPS_REPORT_PERIOD_MIN`, `OPS_REPORT_INTERVAL_MIN` (по умолчанию 60),
`OPS_ALERT_POLL_SEC` (10), `OPS_ALERT_COOLDOWN_MIN` (30),
`OPS_WEBHOOK_URL`, `GRAFANA_ADMIN_PASSWORD`,
`GF_SERVER_ROOT_URL`, `DAILY_PAID_LIMIT` (5), `USER_DAILY_LIMIT` (10),
`CHEAP_MAX_CHARS` (700), `CHEAP_SERVICE_TIER` (`flex`),
`MODEL_MAX_CONCURRENT` (2), `MODEL_MAX_QUEUE` (2),
`MODEL_QUEUE_TIMEOUT_MS` (15000), `MODEL_TIMEOUT_MS` (25000),
`MODEL_MAX_RETRIES` (1), `MODEL_RETRY_DELAY_MS` (250),
`ASSISTANT_CACHE_TTL_MS` (300000), `OPS_CACHE_TTL_MS` (60000),
`OPENAI_FLEX_*_USD_PER_MTOK`. В `.env.production.example` — заглушки.

Метрики дня 34: `tezis_cache_hits_total{route}` / `tezis_cache_misses_total{route}`,
`tezis_model_queue_depth`, `tezis_model_active_calls`,
`tezis_model_queue_wait_seconds`, `tezis_queue_rejected_total{reason}`,
`tezis_model_tier_calls_total{route,model,tier,status}`,
`tezis_limit_rejections_total{reason}`; в `/api/ops/summary` есть
`cache_hits`, `cache_misses`, `cache_hit_rate`, `tiers`.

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
Кнопка «Библиотека» открывает список и карту конспектов: вкладки «Список» и
«Карта», общий поиск, фильтр тем, наблюдения, панель конспекта со связанными
записями, маршрут «Путь отсюда» и переход «Спросить библиотеку» с подставленным
вопросом. Для проверки в симуляторе: `--library` открывает список,
`--library-map` — карту. Кнопка «Спросить библиотеку» открывает чат с
инструментами, RAG и подтверждением изменений;
`--assistant --assistant-count` запускает сценарий подсчёта. После конспекта
приложение показывает «Сохранено в вашу библиотеку» и кнопки «Открыть на карте»
и «Спросить библиотеку».

## Нагрузочный сценарий

`scripts/load-test.mjs` повторяет замер и параллельный burst без
захардкоженного адреса:

```bash
BASE_URL=https://your-domain.example node scripts/load-test.mjs sequence --out after.json
BASE_URL=https://your-domain.example node scripts/load-test.mjs burst --count 6 --out burst.json
```

`sequence` делает новый `/api/brief`, его повтор, два вопроса помощнику и два
вопроса наблюдателю; `burst` отправляет одновременные `/api/brief` с разными
текстами и сохраняет статусы, `code`, задержки и JSON сводок/метрик. Скрипт
делает платные вызовы модели, если в сервисе нет готовых ответов в кэше.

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
- Rate limit, очередь модели, дневной лимит пользователя и кэш ответов
  живут в процессе/файлах `/data` одного VPS; для нескольких инстансов нужен
  общий store. Кэш `/api/assistant/chat` и `/api/ops/ask` ограничен TTL;
  `flex` дешевле, но может быть медленнее standard.
- Лимит пользователя считается по хэшу IP (за UTC-сутки), поэтому несколько
  пользователей за одним NAT делят квоту. Проверка бюджета перед вызовом
  модели не учитывает ещё не завершённые параллельные вызовы; запас
  `BUDGET_RESERVE_USD` снижает риск превышения.
- Дневной расход и счётчики хранятся в `requests.jsonl`,
  `user-limits.json`, `response-cache.json` и `library.json` в volume
  `tezis_data`; секреты и тексты запросов в журнал не пишутся.
- Карта знаний использует эмбеддинги RAG только когда они есть у всех
  конспектов; при неполном покрытии — полный fallback на TF-IDF. Без общих
  слов и без векторов маршрут не строится и честно сообщает об этом.
  Кластеры и подписи зависят от формулировок в библиотеке; раскладка
  детерминирована, подписи расставляются с проверкой пересечений на клиенте.
  В гибридном режиме `shared` может быть пустым, если связь чисто смысловая —
  интерфейс тогда показывает процент сходства.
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
