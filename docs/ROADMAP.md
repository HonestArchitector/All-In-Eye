# All In Eye — Дорожная карта и архитектурные решения

## Продуктовое видение
**All In Eye** — самостоятельный Docker-first инструмент для интерактивной карты распределённых систем (**Code-to-Runtime Architecture Map**):
- **Ресурсно-контейнерная карта:** цветные контейнеры инфраструктуры (`Redis`, `Kafka`, `RabbitMQ`, `PostgreSQL`, `MySQL`, `MongoDB`) с логическими подресурсами внутри (префиксы кэша, топики, очереди, таблицы) и направленными потоками данных (`Service A → Order 1 → Service B`).
- **Без дашборда Score:** фокус на интерактивном планировании архитектуры (**Draft Mode: `As-Is → To-Be`**), **экспорте в 1 клик** (`PNG 2x`, `SVG`, `Mermaid`) для RFC/ADR/Confluence, и **сквозном drill-down** во внутреннюю архитектуру сервиса из Iris `facts.json`.
- **Философия Iris:** факты, топология и объяснимые эвристики — без вердиктов и жёстких порогов приёмки.

## Ключевые архитектурные решения
1. **Прогрессивное обогащение (ноль пустого экрана):**
   - Мгновенный старт: `Load Demo` (`AINE_DEMO=1`) или импорт `docker-compose.yml` (`POST /api/ingest/compose`, `-compose`).
   - Живые ресурсы: OpenTelemetry OTLP/HTTP JSON (`POST /v1/traces`) с нормализацией высокой кардинальности (`a-service-cache:12345` → `a-service-cache:*`, `/orders/42` → `/orders/:id`).
   - Внутренности сервисов: `POST /api/services/{id}/snapshot` (принимает `facts.json` из `iris-ci`).
2. **Анти-спагетти на больших системах:** при > 12 ресурсах в контейнере разделяемые ресурсы (2+ сервиса) остаются видимыми, а приватные сворачиваются в раскрываемые чипы (`Service A (+14)`).
3. **Стек для долгосрочной поддержки людьми:**
   - **Backend:** Go 1.24+, чистые слои (`domain` → `store` → `ingest` → `api`), SQLite (`modernc.org/sqlite`, интерфейс `store.Repository` готов под PostgreSQL), единый бинарник с `embed.FS` для фронтенда.
   - **Frontend:** TypeScript + React 19 + Vite + чистый SVG без тяжёлых UI-фреймворков. Чистые функции в `src/domain/` и `src/layout/` покрыты юнит-тестами (`node --test`).
   - **Общий контракт:** `contracts/topology.schema.json` (`1.0.0`).

---

## Этапы разработки

### Этап 1 — MVP «Интерактивная живая карта в Docker» (Базовая версия готова)
- [x] Каркас репозитория: `backend/`, `web/`, `contracts/topology.schema.json`, `ARCHITECTURE.md`, `Dockerfile`, `docker-compose.demo.yml`.
- [x] Go Backend:
  - [x] `internal/domain/topology.go` (чистый stdlib)
  - [x] `internal/store/sqlite.go` (WAL, автомиграции, сервисы, контейнеры, ресурсы, рёбра, снапшоты, layout, черновики)
  - [x] `internal/ingest/normalize.go` (Redis key prefix, SQL table, HTTP route)
  - [x] `internal/ingest/compose.go` (парсер `docker-compose.yml`: образы инфры vs сервисы, `depends_on` + env URLs)
  - [x] `internal/ingest/otlp.go` (OTLP/HTTP JSON `/v1/traces`: Kafka/RabbitMQ, PostgreSQL/MySQL/Mongo, Redis, HTTP peer)
  - [x] `internal/ingest/demo.go` (канонический стенд `Service A`, `Service B`, `Redis`, `Kafka`, `PostgreSQL` + `facts.json`)
  - [x] `internal/api/server.go` + `embed.FS` + юнит-тесты (`go test ./...`)
- [x] Web UI:
  - [x] Ресурсно-контейнерная карта (`AtlasCanvas.tsx`, `style2Layout.ts`): цветные контейнеры, подресурсы, направленные стрелки, pan/zoom, drag-and-drop с сохранением координат, поиск, Light/Dark тема
  - [x] Анти-спагетти сворачивание (`folding.ts`) + юнит-тесты
  - [x] Режим «План изменений» (`DraftToolbar.tsx`): удаление рёбер, добавление узлов/связей, заметки, сохранение в SQLite
  - [x] Экспорт в 1 клик: `PNG 2x`, `SVG`, `Mermaid` (с учётом Draft Mode)
  - [x] Инспектор (`InspectorPanel.tsx`) + базовый drill-down в слои модулей сервиса (`ServiceDrilldown.tsx`)
- [x] **Доработка Этапа 1:**
  - [x] Фокус на подсистеме (кнопка «Focus on Subsystem» / «Focus on Resource» в инспекторе, баннер активного фокуса + `Esc`, чистая функция `filterTopologyByFocus` с юнит-тестами).
  - [x] Полноценный SVG-рендер архитектуры модулей и типов в `ServiceDrilldown.tsx` (`drilldownLayout.ts` с юнит-тестами, переключение `Modules` / `Modules + Types`, подсветка входящих/исходящих зависимостей, pan/zoom, экспорт `PNG 2x` / `SVG`).
  - [x] Живой демо-стенд в `docker-compose.demo.yml` (встроенный OTLP-генератор `-generate-demo-otlp` в `cmd/aine` + переключатель `Live` автообновления в TopBar).
  - [x] Визуальная проверка в браузере и полировка (убрана сетка, умная сортировка ресурсов по сторонам сервисов, прямые/ортогональные стрелки, чистые боковые коридоры в `Modules + Types`, фикс пассивного `wheel` listener).

### Этап 2 — Межсервисные эвристики + Pull-инспекция инфры + привязка к файлам (Готово)
- [x] Конфиг `aine.yaml` (`aine.example.yaml`, `backend/internal/config/`, `-config` / `AINE_CONFIG`) и pull-скрейперы: **Kafka Admin** (pure Go wire protocol v1), **RabbitMQ Management API**, **PostgreSQL `information_schema`** (pure Go wire protocol v3), **Docker socket (read-only)** + `GET /api/scrape/status` и `POST /api/scrape/run`.
- [x] Включаемый слой эвристик (`GET /api/heuristics`, кнопка `Findings` в TopBar, факты и `confidence`, без вердиктов):
  - *Shared Database Table* (2+ сервиса пишут в одну таблицу)
  - *Orphan Topic / Dead Queue* (нет продюсеров или консьюмеров)
  - *Distributed Cycle* (цикл через брокеры/HTTP)
  - *Cross-Service Blast Radius*
- [x] Привязка топиков/таблиц/кэша к конкретным модулям и файлам внутри `facts.json` (`GET /api/bindings`, `resourceBindings` + fallback inference, переход из ресурса в `ServiceDrilldown` с подсветкой модуля).

### Этап 3 — System-wide MCP, Diff по релизам и платформонезависимая библиотека Iris (Готово)
- [x] GitHub Actions CI (`.github/workflows/ci.yml`: `web` тесты и сборка, `backend` `go vet` / `go test -race` / сборка `aine` и `aine-mcp`, проверка `docker build`).
- [x] Сравнение топологии между релизами (`domain/diff.go`, SQLite-таблица `topology_snapshots`, `GET/POST/DELETE /api/snapshots`, `GET /api/diff`, визуальный режим Diff в Web UI с подсветкой добавленных/удалённых узлов и связей).
- [x] **AINE MCP Server** (`backend/internal/mcp/` + `backend/cmd/aine-mcp`, чистый Go stdlib JSON-RPC stdio, режимы `-db` и `-url`, 5 инструментов: `get_topology_summary`, `get_blast_radius`, `get_findings`, `get_service_architecture`, `compare_releases`).
- [x] Интеграция с платформонезависимой библиотекой / SDK Iris (`contracts/iris-facts.schema.json`, `docs/IRIS_SDK_CONTRACT.md`, поддержка deep-link URL `?service=...&view=architecture&module=...&focus=...`).

### Этап 4 — Enterprise / Cloud (Готово)
- [x] PostgreSQL-реализация `store.Repository` (`backend/internal/store/postgres.go`, `sql_store.go`, автоматический выбор SQLite vs `postgres://` через `store.Open(dsn)` в `aine` и `aine-mcp`).
- [x] Multi-tenant workspaces (`workspaces`, `X-Atlas-Workspace`, переключатель в UI), RBAC/SSO (`backend/internal/auth/`: роли `viewer`/`editor`/`admin`, API-токены, HS256 JWT, trusted reverse-proxy SSO headers для oauth2-proxy/Keycloak/Pomerium), шаринг сохранённых планов (`DraftOverlay`) по публичной read-only ссылке (`POST/DELETE /api/drafts/{id}/share`, `GET /api/share/{token}`, `/?share=<token>`).
- [x] Интеграция с Kubernetes (pull-скрейпер `KubernetesScraper` + push-импорт `POST /api/ingest/k8s` + `deploy/k8s/aine-deployment.yaml`) и OpenTelemetry eBPF Instrumentation / Grafana Beyla (`ingest/otlp.go`: `source: "beyla"`, резолвинг `k8s.deployment.name`, нормализация `.svc.cluster.local`, gRPC, расчёт latency из таймстемпов, `deploy/k8s/beyla-daemonset.yaml`, `docs/KUBERNETES_BEYLA.md`).

---

## Модель Open-Core и границы редакций

- **Self-Hosted (on-prem):** данные не покидают контур компании (0 phone-home, Docker/Helm).
- **Лицензирование:** **GNU AGPL v3.0** для OSS-ядра (`All-In-Eye`) + коммерческая лицензия для **Self-Hosted Enterprise**.
- **Связь с экосистемой Iris:** All In Eye — самостоятельный продукт (100% ценности без статического анализатора), а **Iris CLI** и **Iris SDK** дополняют его code-level drill-down в модули/типы и привязкой ресурсов к файлам.
- **Целевой масштаб:** 20–120 сервисов (домены/K8s namespaces, временные окна, автоматический LOD на чистом SVG).

| Область | OSS Core (`AGPL v3`) | Self-Hosted Enterprise |
| :--- | :--- | :--- |
| **Сбор данных** | Compose, K8s (1 кластер), OTLP (JSON/Protobuf/gRPC), Beyla, Kafka/RabbitMQ/PG/Docker | Multi-Cluster Federation, Cloud Managed Scrapers (AWS/GCP/Azure), Drift-алерты |
| **Визуализация и команды** | Ресурсно-контейнерная карта, Домены/Namespaces, Временные окна, Draft Mode (`As-Is → To-Be`), Export, Release Diff, Iris Drill-Down, Service Catalog, User Flows, Collaboration, Embed | Расширенные корпоративные политики и SLA |
| **CI и ИИ** | Локальный MCP-сервер (`aine-mcp`), REST API, CLI PR Diff (`aine-pr`), Slack/Teams/Telegram webhooks | Remote HTTP/SSE MCP с RBAC |
| **Безопасность и HA** | Открытый режим, API-токены, proxy-SSO, PII Scrubber, Audit Log, `/metrics`, SQLite/PG, HA Leader Election | Нативный OIDC / SCIM 2.0, PostgreSQL RLS, офлайн-лицензия Ed25519, Air-gapped bundle + SLA |

---

### Этап 5 — Production Hardening: Безопасность, OTLP-масштаб, HA и релиз `v1.0.0` (Готово)
- [x] **Высокопроизводительный OTLP Ingest:**
  - [x] Поддержка `OTLP/HTTP Protobuf` (`application/x-protobuf` + `gzip`) и `OTLP/gRPC` (`:4317`, HTTP/2 h2c без тяжёлых внешних зависимостей).
  - [x] In-memory **Batch Aggregator** (схлопывание спанов за окно 3 с + гарантированный flush при graceful shutdown).
- [x] **Безопасность и конфиденциальность:**
  - [x] Настраиваемый CORS allowlist (`corsAllowedOrigins`), Security Headers (`CSP`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `HSTS`) и per-IP Rate Limiter.
  - [x] `trustedProxyCIDRs` для `TrustedProxyHeaders`, хэшированные (SHA-256) API-токены в БД (`api_tokens`, `/api/tokens`) с `expires_at` и отзывом, TTL и отзыв для Share-ссылок (`share_expires_at`).
  - [x] Расширенный **PII Scrubber** в `ingest/normalize.go` (email, телефоны, JWT, API-ключи) и подстановка секретов `${ENV_VAR}` / `*_file` в `aine.yaml`.
  - [x] Неизменяемый **Audit Log** (`audit_events` в БД + `GET /api/audit`) для административных и write-операций.
  - [x] Non-root `Dockerfile` (`10001:10001`, `HEALTHCHECK`), `securityContext`, `resources`, probes и `PodDisruptionBudget` в K8s-манифестах.
- [x] **Отказоустойчивость и эксплуатация:**
  - [x] Раздельные пробы `/healthz` и `/readyz` (с проверкой `db.PingContext` и `dbSchemaVersion`), `/metrics` (Prometheus) и структурированное логирование (`log/slog`) с `X-Request-ID` и редактированием DSN.
  - [x] **HA Leader Election** для pull-скрейперов и фоновой очистки через `pg_try_advisory_lock`.
  - [x] Версионированные миграции БД (`schema_migrations`) и **Retention / TTL** (автоочистка устаревших сервисов, рёбер, снапшотов и аудит-событий).
  - [x] Файл `LICENSE` (`GNU AGPL v3.0`) и документация `docs/SECURITY.md` (Threat Model, Privacy & HA guide).

### Этап 6 — PR Architecture Bot, Домены (20–120 сервисов) и Временные окна (Готово)
- [x] **PR Architecture Bot** (`cmd/aine-pr` + `.github/workflows/aine-pr-bot.yml` + `deploy/ci/gitlab-aine-pr.yml`):
  - [x] Работает без Iris SDK (diff `docker-compose.yml` / K8s YAML против runtime-графа All In Eye или baseline-файлов) и углубляет отчёт до модулей, файлов и shared-таблиц при наличии `facts.json`.
  - [x] Автоматический upsert Markdown-комментария в GitHub PR / GitLab MR: новые/удалённые связи, новые `Findings`, 2-hop blast radius и ссылка на визуальный diff в All In Eye.
- [x] **Домены и K8s Namespaces (масштаб 20–120 сервисов):**
  - [x] Группировка/фильтрация по `domain` / `k8s.namespace` / `owner` со сворачиванием домена в единый агрегированный блок (`domain:<name>`) и провалом внутрь двойным кликом или через `View ▾`.
  - [x] Базовый LOD при отдалении (`zoom < 0.45`), `ETag` (`304 Not Modified`) + `gzip` сжатие на `GET /api/topology`.
- [x] **Временные окна и RED-метрики:**
  - [x] Переключатель окна активности (`Live 15m / 24h / 7d / All`) в UI и `?window=` на API + подсветка «призраков» (stale services без трафика).
  - [x] RED-метрики на рёбрах из OTLP (`errorCount`, `errorRate %`, `p95LatencyMs`, `rps`) с хранением в SQLite/PostgreSQL (миграция v3) и отображением в Инспекторе.
- [x] **Лёгкий Service Catalog:** метаданные сервиса (`description`, `tier`, `repoUrl`, `runbookUrl`, `dashboardUrl`, `onCall`) из K8s annotations (`aine.dev/*`) в Инспекторе с кликабельными ссылками.

### Этап 7 — Совместная работа, User Flows и Embed (Готово)
- [x] **User Flows (пошаговые сценарии):** хранение в БД (`user_flows`, миграция v4), REST API (`GET/PUT/DELETE /api/flows`), интерактивный плеер (`FlowPlayerBar`: `1 → 2 → 3 → 4` с подсветкой шагов на карте) и экспорт в Markdown + Mermaid (`exportFlowToMarkdown`).
- [x] **Collaboration on Boards:** треды комментариев на узлах/рёбрах (`POST /api/drafts/{id}/comments`, `PATCH .../comments/{commentId}`), статусы согласования (`Draft → In Review → Approved → Archived` через `POST /api/drafts/{id}/status`), история версий доски и откат (`draft_versions`, `GET /api/drafts/{id}/versions`, `POST .../restore`).
- [x] **Embed & Уведомления:** безопасный iframe-режим (`/?embed=1`, `embedAllowedOrigins` CSP `frame-ancestors`), серверный live SVG (`GET /api/embed/svg?theme=light|dark&domain=...`) и вебхуки уведомлений (`backend/internal/notify/webhook.go`: Slack, MS Teams, Telegram, Generic + `POST /api/notifications/test`).

### Этап 8 — Self-Hosted Enterprise (Доступно в Enterprise-редакции)
- [x] Нативный **OIDC / OAuth2 (JWKS RS256/ES256 с поддержкой air-gapped)** и **SCIM 2.0** для Okta, Entra ID, Keycloak, Google Workspace.
- [x] **PostgreSQL Row-Level Security (RLS)** для изоляции workspaces на уровне БД.
- [x] Офлайн-проверка подписанной лицензии (**Ed25519**, zero phone-home).
- [x] **Multi-Cluster & Multi-Env Federation** (объединённый граф и матрица дрейфа между окружениями).
- [x] **Cloud Managed Infrastructure Scrapers** (AWS RDS/SQS/SNS/MSK, GCP Cloud SQL/Pub/Sub, Azure Service Bus/CosmosDB).
- [x] **Remote MCP (HTTP JSON-RPC 2.0 + SSE с RBAC и workspace-изоляцией)**, официальный **Helm Chart** (`deploy/helm/aine/`) и **Air-gapped релизный бандл**.

### Бэклог после `v1.0.0` (по запросу команд)
- [ ] **Read-only Git-сканер воркер** на стороне All In Eye (клонирование репозиториев по read-only токену + автозапуск `iris-cli` без изменения клиентских CI-пайплайнов).
- [ ] **Масштаб 120 → 500+ сервисов:** авто-кластеризация доменов и виртуализация рендера.
- [ ] **Автоматический дрейф-мониторинг:** периодическое сравнение живой топологии с эталонным снапшотом и алерты в Slack/Telegram.
