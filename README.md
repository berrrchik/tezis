# Тезис

Демо-стенд: адрес не публикуется.  
Репозиторий: <https://github.com/berrrchik/tezis>  
Runbook: [`deploy/RUNBOOK.md`](deploy/RUNBOOK.md)

AI-конспект текста: резюме, три тезиса и три действия. Одна монорепа, один
контракт, веб и iOS.

```text
apps/api      Node 24 + TypeScript, /api/brief, /api/assistant/*, статика веба
apps/web      TypeScript + Vite
apps/mobile   SwiftUI, .app для симулятора
packages/contracts  contract.json + TS-типы
scripts       generate.mjs → Swift-модели из того же контракта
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
- Кэш — файл, не база; для нескольких инстансов нужен общий store.
- Rate limit в памяти процесса, не распределённый.
