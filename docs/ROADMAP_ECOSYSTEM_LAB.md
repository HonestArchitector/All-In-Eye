# Roadmap: All-In-Eye-OSS — Лабораторный движок, Stress-Test и `@all-in-eye/lab-kit`

> **Назначение документа:** автономный roadmap **исключительно для агента/разработки внутри `All-In-Eye-OSS`**.  
> Все решения зафиксированы по итогам планирования и архитектурного разбора экосистемы (`All-In-Eye-OSS` × `Iris` × приватные хост-приложения).

---

## Границы проекта и инварианты

- **Зона ответственности:** только репозиторий `All-In-Eye-OSS`.
- **Независимость продукта:** All-In-Eye остаётся 100% самостоятельным продуктом (`AGPL-3.0` OSS + коммерческий Dual-License). Никаких зависимостей от внешних хост-приложений или обязательных зависимостей от `Iris`.
- **Лицензирование (критически важно):**
  - Исходный код `All-In-Eye-OSS` остаётся под **GNU AGPL v3.0**.
  - Выделяемый пакет **`@all-in-eye/lab-kit`** (или `@honestarchitector/aine-lab-kit`) **НЕ публикуется под публичным MIT**. Он распространяется как **приватный пакет** (локально через `file:../All-In-Eye-OSS/packages/lab-kit` и через приватный **GitHub Packages** для CI/Docker) по коммерческому гранту автора (Dual-Licensing) для авторизованных хост-приложений.
  - **CLA-гигиена:** до принятия любого нетривиального внешнего PR в UI-модули (`AtlasCanvas`, `ServiceDrilldown`, `clientHeuristics`, `diff`, `stressSimulator`) необходимо автоматизировать проверку CLA (уже зафиксирован в `CONTRIBUTING.md`), чтобы не утратить право на Dual-Licensing.
- **Стиль разработки:** переиспользуем существующие чистые доменные модули (`web/src/domain/*`), чистый SVG (`AtlasCanvas.tsx`, `ServiceDrilldown.tsx`) и тесты `node --test` / `go test ./...`.

---

## Обзор фаз

```mermaid
flowchart LR
    P1["Фаза 1<br/>Blank Boards + CRUD<br/>+ Board↔Board Diff"] --> P2["Фаза 2<br/>Stress-Test & Chaos<br/>Engine (Zero-AI)"]
    P2 --> P3["Фаза 3<br/>Приватный пакет<br/>@all-in-eye/lab-kit"]
    P3 --> P4["Фаза 4<br/>Team Topologies<br/>+ экспорт в lab-kit"]
```

---

## Фаза 1 — Автономные пустые доски (`Blank Boards`), полный CRUD и `Board ↔ Board Diff`

**Цель:** доски должны быть самодостаточными и работать даже при полном отсутствии подключённых Live-источников (compose/K8s/OTLP/scrapers).

### 1.1. Модель данных (`mode: "overlay" | "standalone"`)
- Расширить `DraftOverlay` в `web/src/domain/types.ts`, `backend/internal/domain/` и `backend/internal/store/`:
  - добавить поле `mode?: "overlay" | "standalone"` (обратная совместимость: отсутствие поля трактуется как `"overlay"`).
  - добавить опциональные параметры для будущей симуляции на узлах (`simProfile?: NodeSimProfile`: `capacityRps`, `baseLatencyMs`, `replicas`, `cacheHitRate`) и на рёбрах (`sync?: boolean`, `timeoutMs?: number`).
- **Хранение:**
  - при наличии Go-бэкенда AINE — сохранение в SQLite/PostgreSQL через существующий API досок (с поддержкой создания доски без Live-топологии);
  - в автономном/браузерном режиме — сохранение в `localStorage` + импорт/экспорт в JSON-файл.

### 1.2. Полный CRUD объектов и связей
Доработать `web/src/components/BoardToolPalette.tsx`, `web/src/components/InspectorPanel.tsx` и `web/src/hooks/useBoardState.ts`:
- **Создание / редактирование / удаление узлов:**
  - сервисы (`service`);
  - инфраструктурные контейнеры (`postgres`, `mysql`, `mongodb`, `redis`, `kafka`, `rabbitmq`, `http`);
  - вложенные ресурсы (`table`, `topic`, `queue`, `cache`, `endpoint`, `database`).
- **Создание / редактирование / удаление связей (`DraftEdge`):**
  - выбор типа (`http`, `db`, `cache`, `queue`, `depends_on`), направления (`out`, `in`, `both`), протокола, признака синхронности (`sync: boolean`) и `timeoutMs`.
- Сохранять работу Undo/Redo (`web/src/domain/boardHistory.ts`) и drag-and-drop координат для всех новых операций.

### 1.3. Чистая конвертация и клиентский `Board ↔ Board Diff`
- Добавить чистую функцию `boardToTopology(board: DraftOverlay, liveBase?: Topology): Topology` в `web/src/domain/`.
- Добавить клиентскую функцию `computeTopologyDiff(base: Topology, target: Topology): TopologyDiff` в `web/src/domain/diff.ts` (используя существующий `buildMergedDiffView`).
- В UI сравнения (Diff) поддержать выбор любой пары источников:
  - `Live ↔ Board` (`As-Is → To-Be`);
  - `Board A ↔ Board B` (сравнение двух вариантов архитектуры);
  - `Snapshot ↔ Snapshot` (существующий сценарий).
- Вместе со структурным diff (добавленные/удалённые узлы и рёбра) выводить **дельту объективных находок** по `clientHeuristics.ts`:
  - Shared DB Tables (`Было → Стало`);
  - Distributed Cycles (`Было → Стало`);
  - Orphan Topics/Queues (`Было → Стало`);
  - Max Blast Radius (`Было → Стало`);
  - *(после Фазы 2)* **Breaking Point RPS** (`Было → Стало`).

### Критерии готовности Фазы 1
- [ ] Можно создать чистую доску при пустом Live-графе, собрать архитектуру из сервисов, БД, кэша, брокера и связей, сохранить и загрузить обратно (и через API, и через JSON/localStorage).
- [ ] Работают CRUD и Undo/Redo для всех типов узлов, ресурсов и связей.
- [ ] `computeTopologyDiff` и `boardToTopology` покрыты unit-тестами (`node --test`).
- [ ] `Board ↔ Board Diff` визуально подсвечивает изменения и показывает дельту находок `clientHeuristics`.
- [ ] Go-тесты (`go test ./...`) проходят, существующие overlay-доски не сломаны.

---

## Фаза 2 — Детерминированный визуальный Stress-Test & Chaos Engine (Zero-AI)

**Цель:** дать наглядный клиентский симулятор нагрузки и отказов, который учит **правильной архитектурной интуиции**, а не ложным упрощениям, работает мгновенно и без ИИ.

### 2.1. Чистый движок симуляции (`web/src/domain/stressSimulator.ts`)
- **Умные дефолты по типу узла** (редактируемые в `InspectorPanel`):
  - `capacityRps`, `baseLatencyMs`, `replicas`, для кэша — `cacheHitRate` (`0..1`).
- **Модификаторы реализма и компромиссов (обязательно против ложной интуиции):**
  1. **`readWriteRatio`** (доля чтений/записей на входе): кэш (`Redis`) разгружает **только чтения** и не спасает БД при write-heavy нагрузке.
  2. **`coldStart` / Thundering Herd:** при холодном кэше или резком промахе весь трафик чтений бьёт напрямую в БД, вызывая скачок латентности/ошибок.
  3. **Retry Storm:** при появлении ошибок на синхронном downstream-узле клиентские ретраи умножают входящий RPS на нижний узел, усиливая каскадный отказ.
  4. **Queue Consumer Lag:** брокеры (`Kafka`/`RabbitMQ`) сглаживают пик и не «удаляют» нагрузку — при `producerRps > consumerCapacity` растёт очередь/lag (показывается явно на узле и в отчёте).
  5. **Честная маркировка в UI:** заметный бейдж/пояснение **«Учебная / оценочная модель нагрузки»** (*Educational Load Model* — не заменяет нагрузочное тестирование в k6/Locust).

### 2.2. Chaos-модификаторы
- **`Kill Node`:** отключение выбранного узла (сервис, БД, кэш или брокер) с пересчётом отвалившихся потоков и каскадных ошибок вверх по синхронным связям.
- **`Latency Spike`:** искусственный всплеск задержки на выбранном узле или ребре (проверка накопления P95 и пробития `timeoutMs`).

### 2.3. Два режима запуска
1. **`Instant Snapshot`** — мгновенный детерминированный расчёт на заданном профиле RPS / Chaos.
2. **`Accelerated Ramp-Up`** — экспоненциальная/ступенчатая серия из **10–15 кадров**, ограниченная **≤ 15 секундами** реального времени, с контролами **Play / Pause / Scrub-ползунок по кадрам** и автоматическим вычислением **Breaking Point RPS** (точка, где error rate или latency пересекают порог деградации).

### 2.4. Автогенератор сценариев без ИИ (`generateStressScenarios(topology)`)
Детерминированный анализ графа, предлагающий готовые проверки:
- **Entry-point Spike** — всплеск RPS на входные сервисы (узлы без входящих бизнес-рёбер);
- **Shared DB Contention** — одновременная нагрузка на сервисы, использующие общую таблицу БД;
- **Deep Sync Chain** — прогон по самой длинной синхронной HTTP-цепочке (накопление задержек и риск таймаутов);
- **Single Point of Failure (Chaos)** — `Kill Node` для узла с максимальным `blastRadius`.

### 2.5. Визуализация и интеграция с Diff
- Проброс расчётных `rps`, `p95LatencyMs`, `errorRate` в существующие слои `AtlasCanvas.tsx`, `edgeHealth.ts` и анимацию потоков (`FlowPlayerBar`).
- Панель **Bottleneck Summary** (какой узел перегрузился первым, причина с учётом компромисса — например, *write-heavy*, *cold start*, *retry storm*, *consumer lag* — и каскад последствий).
- Интеграция **Breaking Point RPS** в сравнение `Board ↔ Board Diff` (Фаза 1).

### Критерии готовности Фазы 2
- [ ] Unit-тесты математики симуляции покрывают: `readWriteRatio`, `coldStart`/Thundering Herd, Retry Storm, Queue Lag, `Kill Node`, `Latency Spike`, Instant и Ramp-Up (`Breaking Point RPS`), автогенератор сценариев.
- [ ] `Accelerated Ramp-Up` гарантированно укладывается в ≤ 15 секунд реального времени и позволяет ставить на паузу / скрабить кадры.
- [ ] В UI присутствует явная пометка *«Учебная / оценочная модель нагрузки»*.
- [ ] В `Board ↔ Board Diff` отображается дельта Breaking Point RPS (`Было → Стало`).

---

## Фаза 3 — Приватный пакет `@all-in-eye/lab-kit` (без публичного MIT)

**Цель:** безопасно и чисто экспортировать UI-движок и доменную логику AINE для подключения в авторизованные хост-приложения, сохраняя независимость и защиту Open-Core границы.

### 3.1. Структура и дистрибуция пакета
- Разместить сборку пакета внутри репозитория (например, `packages/lab-kit/` или отдельный entry-target в `web/` с `vite` library mode + генерацией `.d.ts`).
- `package.json`:
  - `"name": "@all-in-eye/lab-kit"` (или приватный скоуп GitHub Packages `@honestarchitector/aine-lab-kit` — согласовать с хост-приложением перед публикацией);
  - `"private": false` только для **приватного** реестра GitHub Packages (или `UNLICENSED` / `"license": "SEE LICENSE IN LICENSE"` — **НЕ `"MIT"`!**);
  - `peerDependencies`: `react ^19`, `react-dom ^19` (избегаем дублирования React в потребителе);
  - ESM-бандл + `.d.ts` + отдельный экспортируемый CSS (`@all-in-eye/lab-kit/styles.css`).
- **Доставка в хост-приложение:**
  - локальная разработка: `"@all-in-eye/lab-kit": "file:../All-In-Eye-OSS/packages/lab-kit"`;
  - CI / Docker-сборки хост-приложения: приватный **GitHub Packages** с токеном в `.npmrc`.

### 3.2. CSS-темизация и защита от Tailwind v4 Preflight
- Перевести цвета канваса, узлов, рёбер, тулбаров и панелей AINE на CSS-переменные с дефолтами из `web/src/theme/tokens.ts`:
  - `--aine-bg`
  - `--aine-surface`
  - `--aine-border`
  - `--aine-text`
  - `--aine-muted`
  - `--aine-accent`
  - `--aine-danger`
  - `--aine-warn`
  - `--aine-ok`
  - `--aine-grid`
- Обернуть все стили пакета в изолированный скоуп `.aine-lab-root` (без глобальных reset-правил на `body`/`*`/`button`), чтобы **Tailwind v4 Preflight** в хост-приложении не ломал SVG, кнопки и шрифты, а сам пакет не ломал стили хоста.
- Обеспечить корректную работу в обоих режимах (Light / Dark) через переопределение `--aine-*`.

### 3.3. Публичный API пакета `@all-in-eye/lab-kit`
- **React-компоненты:**
  - `ArchitectureWorkbench` — чистый лабораторный режим **без chrome AINE** (без OTLP, Auth, Workspaces, навигации по бэкенду); поддерживает передачу начальной/контролируемой доски, палитры, режима (`edit` / `diff` / `stress`), колбэков `onBoardChange` и `onEvaluate`.
  - `ServiceDrilldown` — существующий визуализатор внутренних слоёв/модулей/типов сервиса по `AineFacts` (`facts.json` v1.0.0) с переиспользованием CSS-переменных `--aine-*`.
- **Чистые доменные функции:**
  - `boardToTopology(board, liveBase?)`
  - `computeTopologyDiff(base, target)`
  - `runStressTest(topology, scenario)`
  - `runStressRampUp(topology, scenario)`
  - `generateStressScenarios(topology)`
  - `evaluateArchitectureChallenge(board, challenge)` (100% детерминированная проверка прохождения)
- **TypeScript-типы:** `ArchitectureChallenge`, `ChallengeResult`, `DraftOverlay`, `Topology`, `TopologyDiff`, `StressScenario`, `StressReport`, `NodeSimProfile`, `AineFacts`.

### Критерии готовности Фазы 3
- [ ] Пакет собирается в чистый ESM + `.d.ts` + scoped CSS без ссылок на backend API AINE, `OTLP`, `Auth` или `Workspaces`.
- [ ] Все цвета управляются через `--aine-*` с дефолтами из `tokens.ts`.
- [ ] В `package.json` пакета **нет** публичной лицензии MIT; зафиксирована коммерческая/приватная схема поставки.
- [ ] Проверен smoke-импорт пакета в стороннем Vite + React 19 + Tailwind v4 хост-приложении.

---

## Фаза 4 — Team Topologies (ядро AINE + экспорт в `@all-in-eye/lab-kit`)

**Цель:** добавить полноценное моделирование организационной архитектуры и закона Конвея в AINE с заложенным экспортом в `lab-kit` для будущих учебных заданий в хост-приложениях.

### 4.1. Модель данных (`web/src/domain/types.ts`, `backend/internal/domain/`, `backend/internal/store/`)
- Сущность **`Team`**:
  - `id`, `name`, `description?`, `colorToken?`;
  - `kind`: `"stream-aligned" | "platform" | "enabling" | "complicated-subsystem"`;
  - привязанные сервисы и ресурсы (согласовать с существующим `Service.owner` / `ownerLocked`, не ломая импорт `CODEOWNERS` и Backstage `catalog-info.yaml`).
- Сущность **`TeamInteraction`**:
  - `fromTeamId`, `toTeamId`;
  - `kind`: `"collaboration" | "x-as-a-service" | "facilitating"`;
  - заметки/контракт взаимодействия.

### 4.2. Визуальный слой и CRUD
- Переключаемый оверлей **Teams** на `AtlasCanvas.tsx` (цветовая обводка зон ответственности команд и линии межкомандных взаимодействий).
- CRUD команд и взаимодействий в панели/инспекторе (работает и на Live-карте, и на Standalone-досках).

### 4.3. Эвристики когнитивной нагрузки и закона Конвея (`clientHeuristics.ts`)
- **Cross-Team Shared Database:** одна таблица/БД используется сервисами разных команд.
- **High Cross-Team Coupling:** избыточное количество синхронных связей между командами (особенно несоответствие типу взаимодействия).
- **Cognitive Load Indicator:** число сервисов, ресурсов и активных межкомандных зависимостей на команду (объективные факты без субъективных «оценок»).

### 4.4. Экспорт в `@all-in-eye/lab-kit`
- Экспортировать оверлей команд, CRUD-состояние, типы (`Team`, `TeamInteraction`, `TeamTopologiesFindings`) и проверку Team Topologies в `evaluateArchitectureChallenge` — минорным обновлением приватного пакета.

### Критерии готовности Фазы 4
- [ ] Команды (4 типа) и взаимодействия (3 типа) создаются, редактируются и визуализируются оверлеем на `AtlasCanvas`.
- [ ] Эвристики находят общие БД между командами и показывают когнитивную нагрузку.
- [ ] Team Topologies экспортирован в `@all-in-eye/lab-kit` без breaking changes для контрактов Фазы 3.

---

## Общие межпроектные контракты

### `ArchitectureChallenge` (общий контракт для хост-приложений)
```ts
export type ArchitectureChallengeMode = "refactor" | "design" | "stress-fix";

export interface ArchitectureAcceptanceCriteria {
  maxSharedDbTables?: number;
  maxCycles?: number;
  maxOrphanResources?: number;
  maxBlastRadius?: number;
  requiredNodes?: Array<{ kind: string; minCount: number }>;
  stressTestPass?: {
    scenarioId: string;
    minBreakingPointRps?: number;
    maxErrorRatePercent?: number;
    maxP95LatencyMs?: number;
    mustSurviveChaosNodeIds?: string[];
  };
  // Задел под Фазу 4 (Team Topologies)
  maxCrossTeamSharedDb?: number;
}

export interface ArchitectureChallenge {
  id: string;
  title: string;
  description: string;
  mode: ArchitectureChallengeMode;
  initialBoard: DraftOverlay;
  allowedPalette?: Array<DraftNode["kind"] | DraftContainerKind>;
  stressScenarios?: StressScenario[];
  acceptanceCriteria: ArchitectureAcceptanceCriteria;
  hints: string[];
}

export interface ChallengeResult {
  passed: boolean;
  checks: Array<{
    id: string;
    label: string;
    passed: boolean;
    actual: string | number;
    expected: string | number;
  }>;
  findingsDelta?: Record<string, { before: number; after: number }>;
  breakingPointRps?: { before?: number; after?: number };
}
```

### `AineFacts` (контракт для `ServiceDrilldown`)
Используется существующая схема `contracts/iris-facts.schema.json` (`schemaVersion: "1.0.0"`).

---

## Команды проверки (Verification)

- Фронтенд-домен и тесты: `cd web && npm test` (или `node --test`)
- Сборка фронтенда: `cd web && npm run build`
- Бэкенд Go: `cd backend && go test ./...`
- Сборка приватного пакета (с Фазы 3): сборка `lab-kit` + проверка `.d.ts` и отсутствия утечек глобального CSS.

---

## Next Steps (Queued)

### 1. Visual Polish Pass (выполнено + проверка Live Chrome QA)
- [x] Увеличен базовый шаг между узлами во встроенных шаблонах (`boardTemplates.ts`) и `autoLayoutDraftOverlay`, чтобы пилюли `INSERT` / `consume` / `HTTPS` (и расширенные метрики в Stress-режиме вроде `consume · 280/s 20ms`) не прилегали вплотную к границам карточек.
- [x] Убраны кнопки `AI Brief` / `Brief` из UI (`StressTestPanel.tsx`, `TeamTopologiesPanel.tsx`) и мёртвые обработчики из `App.tsx` и `ArchitectureWorkbench.tsx` (чистые доменные форматтеры сохранены для headless/SDK).
- [x] Автоматически закрываются подменю `RESOURCE TYPE` (`R`), `CONTAINER TYPE` (`G`) и `Templates` (`T`) при переходе в режимы `Stress` или `Teams`.
- [x] Разведён визуальный вес кнопок `Kill Node` (`.btn-chaos-warn`, amber outline) и `Delete` (`.btn-danger`, solid red) в `InspectorPanel.tsx`.
- [x] Выровнена 2-колоночная сетка в `Simulation Profile` (`Replicas` занимает всю ширину, если `Cache Hit Rate` скрыт).
- [x] Добавлены `id` / `name` полям форм в активных панелях и инспекторе для устранения предупреждений DevTools autofill.
- [x] Усилена логика обхода пилюль `SQL` лейблом зоны Team Topologies (`Orders Squad · Stream`) и маршрутизация `XaaS`-кривых вокруг вложенных/перекрывающихся зон.
- [x] Добавлены анимации и интерактивность Stress-Test: живые частицы трафика (`<animateMotion>`) с масштабированием скорости и числа по RPS, пульсирующий ореол критических/деградировавших узлов, полосы утилизации внутри карточек, штриховка `KILLED` и бейдж `+ms`, быстрые hover-действия `KILL`/`UP`/`+500ms` прямо на канвасе, интерактивный ползунок Load + пресеты RPS (`100`–`5k`), кликабельный спарклайн Ramp-Up с выбором скорости (`0.5×`/`1×`/`2×`) и кликабельные чипы каскадного отказа (с поддержкой `prefers-reduced-motion`).

### 2. Game Changers Wave (Board Authoring & Stress / Teams) — выполнено
- [x] **Miro-style Drag-Port-to-Spawn:** перетаскивание связи с порта узла на пустой канвас открывает меню быстрого создания и автосоединения нового узла/контейнера (`onSpawnAndConnect`, с фильтрацией по `allowedPalette`); добавлены ручки изменения размера контейнеров (`computeMinContainerSize`) и drag-to-reparent ресурсов внутрь/наружу контейнеров (`resolveReparentOnDrop` с авто-расширением границ).
- [x] **Direct Canvas Team Topologies Authoring:** режим `+ Lasso Team` (и `Shift+Drag` в режиме Teams) для выделения узлов рамкой и создания команды прямо на канвасе, плюс перетаскивание угловой ручки границы командной зоны для переназначения состава.
- [x] **Stress-Test «Pin Baseline» Loop:** кнопки `Pin Baseline` / `Re-pin` / `Unpin` и полоса сравнения `.stress-baseline-strip` с живыми дельтами Breaking Point RPS, Max P95, Max Error Rate и вердиктом (`Improved` / `Regressed` / `Same`).
- [x] **Multi-select + Bulk Bar:** выделение `Shift+Click` и рамкой `Shift+Drag` (обычный drag по фону сохранён для pan), плавающая панель `.bulk-action-bar` для группового перемещения (без двойного сдвига вложенных ресурсов), удаления, назначения команде и сохранения выделенного фрагмента как пользовательского `UserObjectTemplate` (`captureObjectTemplateFromSelection`).
