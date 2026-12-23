# All In Eye — Руководство пользователя и план развертывания

Этот документ состоит из двух частей:
1. **Руководство пользователя** — как пользоваться всеми возможностями All In Eye в ежедневной работе команды.
2. **План развертывания** — пошаговый переход от запуска на ноутбуке за 3 минуты до Production Kubernetes и Air-Gapped Enterprise.

---

# Часть 1. Руководство пользователя

## 1. Быстрый старт (за 3 минуты)

Есть три способа получить первую карту системы — без ручного рисования:

1. **Интерактивное демо (посмотреть интерфейс прямо сейчас):**
   ```bash
   docker compose -f docker-compose.demo.yml up --build
   ```
   Откройте `http://localhost:8080`. Вы увидите пример микросервисной архитектуры (Transactional Outbox / Inbox: `Service A`, `Service B`, `Redis`, `Kafka`, `PostgreSQL`) и живой генератор OTLP-трассировок.
2. **Из существующего `docker-compose.yml`:**
   - В верхнем меню нажмите **Sources ▾ → Import docker-compose.yml**, либо запустите бинарник с флагом `-compose ./docker-compose.yml`.
3. **Из живого трафика OpenTelemetry / Grafana Beyla:**
   - Укажите в сервисах или OTel Collector:
     - OTLP/HTTP (JSON или Protobuf + gzip): `http://<aine-host>:8080/v1/traces`
     - OTLP/gRPC (h2c): `<aine-host>:4317`
   - Карта сама соберёт сервисы, HTTP/gRPC-вызовы, таблицы PostgreSQL/MySQL/MongoDB, топики Kafka, очереди RabbitMQ и нормализованные префиксы ключей Redis.

---

## 2. Навигация и чтение карты

- **Контейнеры инфраструктуры:** `PostgreSQL`, `MySQL`, `MongoDB`, `Redis`, `Kafka`, `RabbitMQ` отображаются как цветные зоны с логическими ресурсами (таблицами, топиками, очередями, кешами) внутри. Если в контейнере > 12 ресурсов, приватные ресурсы одного сервиса автоматически сворачиваются (anti-spaghetti folding), а общие (shared) всегда остаются на виду.
- **Зум и панорамирование:** колёсико мыши приближает/отдаляет от точки курсора; перетаскивание фона двигает карту; кнопка Fit-to-Screen возвращает всё в центр.
- **Инспектор (клик по любому узлу или стрелке):**
  - Для **сервиса**: статус (`Active / Idle / Stale`), `Domain / Namespace`, `Owner`, `Health`, `Latency`, `Throughput`, **Blast Radius** (какие соседние сервисы затронет изменение), **Connected Resources** и **Service Catalog** (`Tier`, `On-Call`, описание, ссылки на `Repository`, `Runbook`, `Dashboard`).
  - Для **связи (ребра)**: протокол, направление, список операций (SQL/HTTP/gRPC/Kafka), а также **RED-метрики** (`Avg / P95 Latency`, `RPS`, `Error Rate %`, `errorCount`).
- **Focus Mode:** нажмите **Focus** в Инспекторе (или `Esc` для выхода), чтобы изолировать подсистему вокруг одного сервиса или ресурса.
- **Домены и Временные окна (`View ▾`):**
  - **Activity Window (`15m / 24h / 7d / All`):** сервисы без трафика в выбранном окне подсвечиваются полупрозрачным пунктиром («призраки»), помогая находить заброшенные ворклоады.
  - **Domains / Namespaces:** можно свернуть целый домен в один блок (`Fold`) или провалиться внутрь домена (двойной клик по свёрнутому блоку или выбор в `View ▾`). При отдалении (`zoom < 0.45`) автоматически включается облегчённый режим **LOD**.
- **Findings (кнопка в верхней панели):** включает слой объективных архитектурных фактов (без субъективных оценок «хорошо/плохо»): общие таблицы БД (`shared_db_table`), осиротевшие топики (`orphan_resource`), распределённые циклы (`distributed_cycle`), узлы с высоким blast radius — с указанием `confidence %` и доказательств.

---

## 3. Планирование изменений (`Live` vs `Editable Boards`)

В All In Eye живая карта (`Live Architecture`) всегда защищена от случайных правок (**Read-only**).

1. Нажмите **Fork to Board** (или выберите создание доски в списке пространств слева сверху) — создастся изолированный дубликат текущей карты.
2. На редактируемой доске вы можете:
   - пометить существующую связь на удаление (выберите связь → `Mark for Removal` или клавиша `Del` — станет красной пунктирной);
   - добавить планируемые сервисы/топики/таблицы/кеши и новые связи (зелёный пунктир);
   - расставить текстовые заметки и передвинуть карточки.
3. **Совместная работа (Collaboration):**
   - В Инспекторе редактируемой доски переключайте статус согласования: **`draft → in_review → approved → archived`**.
   - Оставляйте комментарии на конкретных сервисах, рёбрах или всей доске и отмечайте их как `Resolve`.
   - При каждом сохранении и смене статуса автоматически сохраняется снимок в **Version History** — можно в любой момент нажать `Restore` и откатить доску.
4. **Шаринг и Экспорт:**
   - **Share Link:** создаёт публичную read-only ссылку `/?share=<token>` (через API поддерживается TTL `ttlHours` / `expiresAt` и мгновенный отзыв).
   - **Export ▾:** `PNG (2x)`, векторный `SVG` или `Mermaid` (с учётом всех правок на доске) для RFC, PR и Confluence.

---

## 4. User Flows, Embed, Code Drill-Down, MCP и PR Bot

- **User Flows (`View ▾ → User Flows`):** запускает пошаговый плеер бизнес-сценария (`1 → 2 → 3 → 4`) поверх карты с подсветкой маршрута и кнопкой **Export MD** (Markdown + Mermaid flowchart).
- **Embed для Confluence / Notion / Backstage:**
  - Интерактивный `iframe`: `https://<aine>/?embed=1` (или с `&share=<token>`). Для защиты настройте `security.embedAllowedOrigins` в `aine.yaml`.
  - Живой серверный SVG (вставляется как обычная картинка): `https://<aine>/api/embed/svg?theme=light&domain=orders`.
- **Сквозной Code Drill-Down (Zero-SDK через Iris CLI или опциональный Iris SDK):**
  - **Без добавления зависимостей в код:** запустите автономный сканер `iris-cli scan ./src --out facts.json` в CI (или локально) и загрузите результат через `POST /api/services/{id}/snapshot`.
  - **Опционально через Iris SDK:** для команд, которым нужны архитектурные тесты и бизнес-аннотации прямо внутри проекта.
  - Двойной клик по сервису открывает его внутренние слои, модули, типы и привязку ресурсов к конкретным файлам кода; если `facts.json` не загружен, All In Eye остаётся полностью функциональным и показывает ссылки из Service Catalog (репозиторий, runbook, dashboard).
- **ИИ-ассистенты (MCP):**
  - Локальный stdio-сервер: `aine-mcp -url http://localhost:8080` (или напрямую к БД `-db ./data/aine.db`). Инструменты: `get_topology_summary`, `get_blast_radius`, `get_findings`, `get_service_architecture`, `compare_releases`.
  - Удалённый Enterprise MCP (`POST /api/mcp` и `GET /api/mcp/sse` с RBAC и `X-Atlas-Workspace`) доступен в Self-Hosted Enterprise.
- **PR Architecture Bot (`aine-pr`):**
  - Готовые шаблоны: [`.github/workflows/aine-pr-bot.yml`](../.github/workflows/aine-pr-bot.yml) и [`deploy/ci/gitlab-aine-pr.yml`](../deploy/ci/gitlab-aine-pr.yml).
  - Работает автономно на `docker-compose.yml` / K8s YAML против живого All In Eye (или baseline-файла) и при наличии `facts.json` углубляет комментарий в PR до конкретных модулей и файлов.

---

# Часть 2. Поэтапный план развертывания

Переходите на следующий уровень только тогда, когда в этом появилась реальная потребность.

```mermaid
flowchart LR
    L1["Уровень 1<br/>Ноутбук (Docker + SQLite)<br/>3 минуты"] --> L2["Уровень 2<br/>Командный сервер<br/>(Docker + Postgres + SSO)"]
    L2 --> L3["Уровень 3<br/>Production Kubernetes<br/>(Helm + HA + Beyla)"]
    L3 --> L4["Уровень 4<br/>Air-Gapped Enterprise<br/>(Offline Bundle + RLS + License)"]
```

## Уровень 1. Локально на ноутбуке (для себя и демо команде)
- **Хранилище:** встроенный SQLite (`/data/aine.db`), ноль внешних сервисов.
- **Запуск:**
  ```bash
  docker run -d --name aine \
    -p 8080:8080 -p 4317:4317 \
    -e AINE_DEMO=1 \
    -v aine_data:/data \
    ghcr.io/honestarchitector/aine:1.0.0
  ```
- **Когда достаточно:** личный анализ проекта, демонстрация коллегам, локальная разработка.

## Уровень 2. Командный сервер (1–3 команды, 5–30 сервисов)
- **Хранилище:** PostgreSQL (`AINE_DB=postgres://aine:...@pg-host:5432/aine?sslmode=require`). Миграции `schema_migrations` применяются автоматически при старте.
- **Конфигурация (`aine.yaml`):**
  - Включите `auth.enabled: true`, настройте `trustedProxyHeaders: true` + **обязательно** `trustedProxyCidrs` (IP вашего Nginx / Traefik / oauth2-proxy / Keycloak).
  - Настройте `security.corsAllowedOrigins`, `security.rateLimitRps`, `retention.nodeTtl: "168h"`.
  - Подключите pull-скрейперы (`scrape.kafka`, `scrape.postgres`, `scrape.rabbitmq`, `scrape.docker`) и уведомления (`notifications.webhooks` для Slack/Teams/Telegram).
  - Выпустите отдельные хэшированные API-токены (`POST /api/tokens`) для CI/CD и OTLP-коллекторов с ограниченным сроком жизни (`ttlHours`).
  - Подключите PR Architecture Bot (`cmd/aine-pr`) в GitHub Actions / GitLab CI.

## Уровень 3. Production Kubernetes (HA, 20–120+ сервисов)
- **Инструмент:** официальный Helm Chart [`deploy/helm/aine/`](../deploy/helm/aine/).
- **Шаги:**
  1. Создайте Kubernetes Secret `aine-secrets` с ключом `postgres-dsn`.
  2. Установите чарт:
     ```bash
     helm upgrade --install aine deploy/helm/aine \
       --namespace observability --create-namespace \
       --set replicaCount=2
     ```
  3. (Рекомендуется) Разверните Grafana Beyla (`deploy/k8s/beyla-daemonset.yaml`), направив eBPF OTLP-трассировки на `aine.observability.svc:4317` — карта построится без изменения кода сервисов!
  4. Подключите Prometheus к `/metrics` (аннотации `prometheus.io/scrape: "true"` уже добавлены в чарт) и настройте сбор JSON-логов (`AINE_LOG_FORMAT=json`).
- **Отказоустойчивость:** при `replicaCount >= 2` pull-скрейперы и Retention/TTL автоматически координируются через PostgreSQL `pg_try_advisory_lock` (работает ровно один лидер), а `PodDisruptionBudget` (`minAvailable: 1`) защищает сервис при обновлениях кластера.

## Уровень 4. Air-Gapped Self-Hosted Enterprise (закрытый контур без интернета)
Для развертывания в полностью изолированных сетях (air-gapped VPC) редакция **Self-Hosted Enterprise** поставляется с готовым офлайн-бандлом (образы + SHA-256 + Helm Chart), нативным OIDC (`jwksFile` для `RS256`/`ES256`), SCIM 2.0, PostgreSQL Row-Level Security и офлайн-лицензией Ed25519 (**0 phone-home**).

---

## Диагностика (Troubleshooting)

| Симптом | Что проверить |
| :--- | :--- |
| Контейнер не проходит `readinessProbe` | Вызовите `GET /readyz`: проверьте доступность PostgreSQL и корректность `AINE_DB`. |
| `401 Unauthorized` за reverse-proxy | Проверьте, что IP-адрес прокси включён в `auth.trustedProxyCidrs` в `aine.yaml`. |
| `429 Too Many Requests` от OTLP-коллектора | Увеличьте `security.otlpRateLimitRps` и `security.otlpRateLimitBurst` в `aine.yaml`. |
| Карта пустая после отправки OTLP | Включите `AINE_LOG_LEVEL=debug`, проверьте `atlas_otlp_batches_total` и `atlas_otlp_errors_total` на `GET /metrics`; убедитесь, что у спанов заполнен `service.name` (или `k8s.deployment.name`). |
| `iframe` не открывается в Confluence/Notion | Добавьте домен Confluence/Notion в `security.embedAllowedOrigins` в `aine.yaml` и используйте URL с `?embed=1`. |
