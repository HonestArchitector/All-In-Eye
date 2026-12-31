# Changelog

All notable changes to **All In Eye (AINE)** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.3.0] - 2026-12-31

### Wave 0 — Structural Refactoring & Test Foundations
- **Modularized CSS & canvas helpers:** Split monolithic `web/src/styles.css` into focused stylesheets (`web/src/styles/changes.css`, `dropzone.css`, `modals.css`, `team-topologies.css`) and extracted `canvasGeometry.ts`, `stressOverlay.tsx`, `stressProfiles.ts`, and `stressBaseline.ts`.
- **Expanded test coverage:** Added backend store test suites (`collaboration_and_core_test.go`, `local_auth_store_test.go`) and frontend unit test suites (`client.test.ts`, `canvasGeometry.test.ts`, `drift.test.ts`).

### Wave 1 — System Design Vocabulary & Topology Failure Physics
- **6 Behavioral Archetypes & 5 Layers:** Added `NodeArchetype` (`entry`, `edge_cache`, `router`, `compute`, `datastore`, `broker`) across `ArchitectureLayer` groups (`edge`, `routing`, `compute`, `storage`, `async`) in `web/src/domain/architecturePresets.ts`.
- **13 Architecture Presets (`P` & `Ctrl+K` / `⌘K`):** Added quick-insert presets with tuned default simulation profiles (`Client / Browser`, `CDN / Edge Cache`, `Load Balancer`, `API Gateway`, `Rate Limiter`, `Background Worker`, `Cron / Scheduler`, `Object Storage (S3)`, `Search / Elasticsearch`, `OLAP / ClickHouse`, `CDC / Stream Pipeline`, `Dead Letter Queue (DLQ)`, `External 3rd-Party API`) accessible from the **`P` Components** palette and Command Palette.
- **AZ, Sharding & Replication Failure Physics:** Added `zone` metadata on draft nodes and containers, extended `NodeSimProfile` with `shards`, `hotShardSkew`, `readRatio`, and `role` (`primary` | `replica`), added the `replication` edge kind, and added **Availability Zone Failure chaos (`Chaos: Kill AZ`)** in the Stress-Test simulator.
- **`ScalingZoneSection` Inspector & Compact Canvas Badges:** Added progressive-disclosure scaling, sharding, replication-role, and zone controls in the Inspector (`ScalingZoneSection.tsx`, embedded in both the main app and `ArchitectureWorkbench`), plus compact offset node badges (`AZ`, `×N`, `Nsh` highlighted amber when `hotShardSkew >= 0.5`, and `RO`).
- **3 New Starter Templates:** Added `High-Load Web (CDN + LB + Read Replica)`, `CQRS + Search + OLAP Pipeline`, and `Multi-AZ Active-Active Failover` to `BOARD_TEMPLATES`.
- **3 New Topology Failure Heuristics:** Added `single_point_of_failure`, `hot_shard_risk`, and `single_az_exposure` in `clientHeuristics.ts`, wired into Diff summaries and `challengeEvaluator`.

### Wave 2 — Edge Resilience Policies & Iterative Fixed-Point Solver
- **`EdgeResiliencePolicy` Domain Model:** Added `web/src/domain/edgeResilience.ts` supporting **Circuit Breaker** (`errorThresholdPercent` `1–100`, fallback `fail_fast` | `degraded_ok`), **Rate Limit** (`maxRps` `1–1,000,000`), **Retry Policy** (`maxAttempts` `0–5` where `0` explicitly disables retries, optional `budgetFraction` `0.05–1`), and **Bulkhead** (`maxConcurrent` `1–10,000`), with deterministic validation and cloning helpers.
- **Backend Schema & Validation Parity:** Updated `backend/internal/domain/topology.go` to use `*float64` pointer fields for `BaseLatencyMs` and `CacheHitRate` (preserving explicit zero values vs. omitted defaults), added `validateSimProfile` and `validateEdgeResiliencePolicy`, and hardened `validateDraftOverlay` in `backend/internal/api/server.go` with collection caps (`2,000` containers/nodes/notes, `4,000` edges/positions), length checks, and strict kind/direction enum allowlists mirroring `boardStorage.ts`.
- **Bounded Multi-Pass Iterative Solver:** Upgraded `stressSimulator.ts` to run a bounded multi-pass fixed-point solver (`MAX_SOLVER_PASSES = 5`, `MAX_PROPAGATION_DEPTH = 12`) modeling rate-limit shedding, retry amplification within retry budgets, bulkhead saturation, circuit-breaker tripping, and fallback routing.
- **3 New Resilience Heuristics:** Added `retry_storm_risk` (nested retry storm chains and unbounded retry risk), `timeout_cascade` (inverted timeout budgets, unbounded sync call chains, and unprotected external API calls), and `dual_write_hazard`.
- **2 New Resilience Starter Templates:** Added `Resilient 3rd-Party (RateLimit + CB + DLQ)` and `Transactional Outbox + CDC (Zero Dual-Write)` (total: **9 built-in templates**).
- **Challenge Evaluator Extensions:** Added `maxSinglePointsOfFailure`, `maxHotShardRisks`, `maxSingleAzExposure`, `maxRetryStormRisks`, `maxTimeoutCascades`, `maxDualWriteHazards`, `requiredResiliencePolicies`, `mustSurviveChaosZones`, `maxOpenCircuitBreakers`, and `maxShedRps` acceptance checks in `challengeEvaluator.ts`.
- **`EdgeResilienceSection`, Diff Delta Rows & `CB OPEN` Visuals:** Added the progressive-disclosure `EdgeResilienceSection` editor on draft edges, conditional Diff delta rows (`SPOF`, `Hot Shard`, `Single-AZ`, `Retry`, `Timeout`, `Dual-Write`, `BP RPS (est.)`), and single compact edge pills (`CB`, `RL`, `RT`/`RT0`, `BH`, `SHED`, `TIMEOUT`, `BH FULL`, and bold white-on-crimson **`CB OPEN`** with dashed red stroke `8 6` and paused traffic particles via `edgeResilienceVisuals.ts`).

### Pre-Release Hardening, Accessibility & Visual QA
- **`lab-kit` Stress-Mode Selection & Inspector Parity:** Added `allowSelection` to `AtlasCanvas` so nodes and edges remain inspectable during Stress mode inside `ArchitectureWorkbench`, embedded `ScalingZoneSection` and `EdgeResilienceSection`, and added `Base Latency (ms)` input on containers.
- **WCAG AA Contrast & Theme Polish:** Darkened Light-theme muted canvas token (`#64748b` → `#52627a`), introduced accessible semantic text tokens (`--aine-warn-text`, `--aine-danger-text`, `--aine-ok-text`), and tightened contrast across badges, pills, buttons, and `CB OPEN` states in both Light and Dark themes.
- **Keyboard & ARIA Parity:** Added `combobox`/`listbox`/`aria-activedescendant` semantics and per-group empty-query caps in `CommandPalette`, `aria-controls`/`aria-haspopup`/`role="dialog"` and `ArrowLeft`/`ArrowRight` navigation plus capture-phase `Escape` isolation in `BoardToolPalette`, `aria-expanded` and `aria-describedby` in `StressTestPanel`, and `aria-label` close buttons in `ArchitectureWorkbench`.
- **Stress Simulator Safety & Baseline Accuracy:** Added `MAX_SYNC_CHAIN_VISITS = 10_000` DFS visit cap in `findLongestSyncChain`, finite `NaN` sanitization and clamping on `targetRps`/`maxRps`, per-node `NodeSimProfile.readRatio` override propagation, cycle-safe cache revisit damping, and significant Breaking Point drop regression detection in `computeStressBaselineDelta` (`stressBaseline.ts`).
- **Board Storage Comments Preservation:** Added `normalizeComments` in `web/src/domain/boardStorage.ts` so draft board comments are validated and preserved across JSON save/import round-trips without stripping.
- **Viewport & Layout Visual QA Fixes:** Clamped `T` Templates popover to the viewport, widened `P` Components popover (`min(468px, calc(100vw - 384px))` when shifted) so zero labels truncate, introduced non-overlapping Stress panel bounds (`--stress-left` / `--stress-right`), switched numeric inputs to `step={1}` with draft-commit on blur/Enter, offset compact node badges cleanly, added inline `Auto-swept` hint during Ramp-Up, ellipsized long names in `Chaos: Kill Node`, kept the `Regressed` baseline comparison strip single-line, and refreshed Dark-theme showcase screenshots (`blank-board-authoring.png`, `stress-test-mode.png`).
- **Backend Error Logging & `go.mod` Hygiene:** Logged revision-conflict fetch and version-snapshot write failures in `backend/internal/api/server.go` instead of silently discarding them, and promoted `github.com/lib/pq` to a direct `require` in `backend/go.mod`.
- **Packaging Note:** Kept the core strictly Zero-AI (no `AI Brief` UI buttons; `aine-mcp` and `Iris` remain optional) and preserved `packages/lab-kit` under Private Dual-License / AGPL-3.0 (`"private": true`, `"license": "SEE LICENSE IN LICENSE"`).

### Template-First Onboarding & Empty Boards
- **Template-first empty app onboarding (`web/src/App.tsx`):** Opening AINE without a live system connected now surfaces **4 featured starter templates** (`Microservice + PG + Redis`, `High-Load Web (CDN + LB + Read Replica)`, `Resilient 3rd-Party (RateLimit + CB + DLQ)`, `Transactional Outbox + CDC (Zero Dual-Write)`) first in a 2×2 `.onboarding-template-grid` with concise capability tags and a `Show all 9 templates` / `Show fewer templates` toggle (symmetrical full-width span on the 9th card via `.onboarding-template-card:last-child:nth-child(odd)`), launching a populated standalone board in 1 click ahead of connect/import/`+ Blank Board` actions.
- **Template-first empty standalone boards (`web/src/components/AtlasCanvas.tsx`):** Empty standalone boards (`.board-empty-onboarding.board-empty-onboarding--templates`) also present the 4 featured starter templates first when `onInsertTemplate` is provided and palette restrictions are unset (`!allowedPalette`), while keeping restricted lab challenges locked to their allowed palette (`allowedPalette`).
- **Deterministic template helpers (`web/src/domain/boardTemplates.ts`, `web/src/hooks/useBoardState.ts`, `web/src/lab-kit/index.ts`):** Added `FEATURED_STARTER_TEMPLATE_IDS`, `getFeaturedStarterTemplates()`, and `buildBoardFromTemplate()` (with optional `tags` populated across all 9 `BOARD_TEMPLATES`), exported from `@all-in-eye/lab-kit`, plus `useBoardState.handleCreateBoardFromTemplate()`.

## [1.2.0] - 2026-12-30

### Design Workbench: Blank Boards & Reusable Templates
- **Standalone Blank / Design Boards:** Create isolated architecture boards directly via **`+ New Blank Board`** (no live telemetry or cluster required), fork from live topology, or import/export full JSON snapshots (`Import Board (.json)`), styled identically to the main system map.
- **Built-in & Custom Templates:** Added 4 starter Pattern Templates (`Microservice + PG + Redis`, `Transactional Outbox + Kafka`, `API Gateway + BFF + 2 Services`, `Event-Driven Saga`), reusable custom **`My Templates`** (capture from full board or multi-selection normalized to `(0, 0)`), and portable Team Topologies **`Presets`**.

### Miro-Style Canvas Authoring
- **Drag-Port-to-Spawn:** Drag a connection from any node port onto empty canvas space to open the **`Spawn & Connect`** popover and atomically create + wire the new node or container.
- **Container Resize & Drag-to-Reparent:** Added bottom-right corner resize handles on draft containers (16px grid snap with automatic minimum-bounds floor so child nodes are never clipped) and drag-to-reparent for non-service resource nodes (auto-expanding container bounds on drop or detaching outside).
- **Multi-Select & Floating Bulk Action Bar:** Added `Shift+Click` and `Shift+Drag` marquee selection (preserving plain drag as pan), synchronized group move (avoiding double-shifting children inside selected containers), `Delete`/`Backspace`, and the floating Bulk Action Bar (`Save Template`, `Assign to Team…`, `Delete`, `Clear`).

### Interactive & Animated Stress-Test & Chaos Simulator (Zero-AI)
- **Visual Traffic & Fault Telemetry:** Added SVG `<animateMotion>` traffic particles scaled to edge RPS, hover path emphasis, pulsing critical/degraded halos, card utilization bars, `KILLED` hatching, and inline `+ms` latency spike badges.
- **Interactive Controls & On-Canvas Chaos:** Added hover chaos pills (`KILL` / `UP`, `+500ms` / `0ms`) styled for both Dark and Light themes, Load RPS slider + presets (`100`, `500`, `1k`, `2.5k`, `5k`), clickable Ramp-Up sparkline with `0.5×` / `1×` / `2×` playback speed, and clickable cascade chips.
- **`Pin Baseline` (`Before → After`) Loop:** Pin any simulation run to track live deltas for Breaking Point RPS, Max P95 Latency, Max Error Rate, and verdict (`Improved` / `Regressed` / `Same`), prioritizing regression detection so status/latency/error spikes are never masked by small breaking-point jitter.
- **Strictly Zero-AI UI:** Removed `AI Brief` buttons from the Stress-Test and Team Topologies panels while preserving headless text formatter helpers in the SDK for optional AI/MCP integrations.

### Team Topologies, Board Diff & Embeddable Lab Kit
- **Team Topologies & Conway's Law Mode:** Added `Stream-Aligned`, `Platform`, `Enabling`, and `Complicated Subsystem` ownership zones, obstacle-aware `X-as-a-Service`, `Collaboration`, and `Facilitating` link routing (scoring sampled quadratic Bezier points around intermediate zones and pills), direct canvas **`+ Lasso Team`** creation, corner resize handles to reassign enclosed members, `Conway & Load` diagnostics, and `Sync from Owners`.
- **`Board ↔ Board Diff`:** Compare `Live ↔ Board`, `Board A ↔ Board B`, or `Release → Live` with structural finding deltas and estimated Breaking Point RPS changes.
- **Private `@all-in-eye/lab-kit` v0.2.0:** Scoped `.aine-lab-root` CSS workbench package exposing `ArchitectureWorkbench` (4 modes: `edit`, `diff`, `stress`, `teams`), `PinnedStressBaseline`, `StressBaselineDelta`, `createPinnedBaseline`, `computeStressBaselineDelta`, `captureObjectTemplateFromSelection`, and Team Topologies utilities under private Dual-License / AGPL-3.0 (`SEE LICENSE IN LICENSE`).

### Documentation & Visual Showcase
- Updated `README.md` and `packages/lab-kit/README.md` with full Design Workbench documentation, shortcuts, SDK export matrix, and new Dark-theme showcase screenshots (`blank-board-authoring.png`, `stress-test-mode.png`, `team-topologies-mode.png`).

## [1.1.0] - 2026-12-28

### Real-Cluster Graph & Database Fidelity
- **Per-database container separation:** Keyed OTLP database containers by `(kind, host, db.name)` instead of collapsing distinct databases or hosts into a single shared node.
- **Schema-aware multi-table SQL extraction:** Added `ExtractSQLTables`, `ExtractSQLStatementVerb`, and `NormalizeSQLTableName` to extract tables from `FROM`, `JOIN`, `INTO`, `UPDATE`, and `USING` clauses while filtering CTE aliases, preserving non-`public` schemas (e.g., `auth.users`), and marking secondary tables as read edges (`SELECT`).
- **Unified canonical resource IDs:** Shared `CanonicalResourceID`, `CanonicalDBContainer`, and `CanonicalBrokerOrCacheContainer` across OTLP ingest and PostgreSQL, Kafka, RabbitMQ, and Redis pull scrapers so runtime edges and scraped inventory merge onto the same nodes without duplicates.
- **Honest database nodes:** Emits `database` resources instead of synthetic `table` placeholders when SQL statements or table names are not visible; skips `database` resources in shared-table write heuristics (backend and client Dropzone parity).

### Production Brokers, Kubernetes & OTel Fan-Out
- **Kafka TLS & SASL pull scraper:** Added pure-stdlib TLS 1.2+ (`tls`, `tlsInsecureSkipVerify`, `tlsRootCert`) and Kafka Wire Protocol SASL (`SaslHandshake v1` + `SaslAuthenticate v1`) supporting `PLAIN`, `SCRAM-SHA-256`, and `SCRAM-SHA-512` (including `saslPasswordFile`).
- **Kubernetes `ConfigMap`, YAML `Secret` & DNS host matching:** Resolved `envFrom` and `env[].valueFrom` (`configMapKeyRef`, `secretKeyRef`) from in-memory `ConfigMap` (`data`) and YAML-supplied `Secret` (`stringData` + base64 `data`) manifests, added best-effort live `ConfigMap` fetches in `KubernetesScraper` (never fetching live cluster `Secrets`), and upgraded host matching to recognize `.svc` and `.svc.cluster.local` Kubernetes DNS suffixes while avoiding substring false positives.
- **OTel Collector fan-out template:** Added `deploy/otel/otel-collector-aine-fanout.yaml` with filtered, 20% probabilistic-sampled, gzip-compressed `traces/aine` export and linked it from `docs/CONNECTING_SERVICES.md`.

### Entity Resolution & Ownership Hygiene
- **Configurable service aliases (`identity.serviceAliases`):** Applied canonical alias mappings across OTLP, Kubernetes, Compose, and pull scrapers inside `ApplyBatch` to merge duplicate service names cleanly.
- **Kubernetes pod & peer normalization:** Normalized `k8s.pod.name` ReplicaSet/StatefulSet fallback names and trimmed `.svc` / `:port` suffixes in peer service resolution.
- **Grouped `Unowned Services` finding:** Added a medium-confidence grouped `unowned_service` heuristic finding (excluding `svc:ingress-*`) with full Go backend and TypeScript Dropzone parity.

### Scale & Compact MCP Context (`aine-mcp`)
- **Compact `get_topology_summary`:** Added `compact` (auto-enabled above `25` services or `100` resources), `domain`, and `limit` parameters, keeping compact responses under `16 KiB` on an 85-service / 340-resource topology.
- **Ownership-aware Blast Radius:** Added `owner` to `BlastRadiusPeer` / `ServiceBlastRadius` plus sorted unique `affectedOwners` so AI coding agents see which teams are impacted.
- **Messy-scale stress tests:** Added Go (`backend/internal/domain/scale_stress_test.go`, `TestMCPCompactTopologySummaryAtScale`) and TypeScript (`web/src/domain/scaleStress.test.ts`) stress tests covering 85 services, 200 tables across 8 PostgreSQL databases, 100 Kafka topics, and 400+ edges.

### UI, Build & CI
- **Canvas & Dropzone polish:** Refined `AtlasCanvas`, `DropzoneView`, connector routing (enforced `>= 18px` endpoint arrowhead clearance stubs and avoided own-card grazing), SVG/PNG export font fidelity (inlined resolved `--font-sans` / `--font-mono` stacks on exported `<svg>` and `<text>` elements), domain grouping, and client YAML parsing.
- **Go 1.26 upgrade:** Upgraded CI, Release, Pages, PR Bot workflows, and `Dockerfile` from EOL Go `1.24` to Go `1.26`, resolving `govulncheck` stdlib CVE failures.
- **Deterministic tests:** Relaxed the `-race` wall-clock budget in `TestMCPCompactTopologySummaryAtScale` and stabilized same-second timestamp ordering in `TestDriftSameSecondAutoDigestFeedOrderAndEmailActorMasking`.

## [1.0.1] - 2026-12-26

### Security Hardening
- **Helm & Kubernetes defaults:** Enabled `auth.enabled: true` and `auth.localAuth: true` by default in `deploy/helm/aine/values.yaml`, moved `aine.yaml` from a plaintext `ConfigMap` to a Kubernetes `Secret` (with `config.existingSecret` support and `checksum/config` rollout annotation), added a dedicated `metrics.port: 9090` (`AINE_METRICS_ADDR: ":9090"`, `prometheus.io/port: "9090"`) so Prometheus scrapes `/metrics` without `401`, and changed `NetworkPolicy` to fail-closed `ingress: []` by default (with explicit `ingressAllowAll`, `ingressPodSelectors`, `metrics.scrapeNamespaces`, and broker/DB egress preset docs).
- **Beyla DaemonSet hardening:** Replaced `privileged: true` in `deploy/k8s/beyla-daemonset.yaml` with minimal eBPF capabilities, added `resources`, a dedicated `ServiceAccount` (`automountServiceAccountToken: false`), guidance for pinning `@sha256` digests and `hostPID: true`, and optional `OTEL_EXPORTER_OTLP_HEADERS` via `secretKeyRef` + TLS endpoint guidance.
- **Unauthenticated & plaintext guardrails:** Logged loud `WARN` messages when binding non-loopback HTTP/gRPC listeners without auth or TLS; made `OTLPGRPCHandler` fail closed (`UNAUTHENTICATED`) when `authFn == nil` and added `NewOTLPGRPCServerWithTLS` (`TLS 1.2+`); blocked PostgreSQL `CleartextPassword` (`authType == 3`) over non-TLS unless `sslMode: disable` is explicitly set and added loud warnings on `prefer` downgrade / unverified TLS.
- **`netguard`, scrapers & MCP SSRF defense:** Split `AllowLoopback` and `AllowCGNAT` from `AllowPrivateNetworks` in `netguard.Policy` while keeping cloud metadata/link-local ranges unconditionally blocked; wired `netguard` into config-loaded Docker/Kafka/PostgreSQL scrapers and `mcp.HTTPSource` (with `16 MiB` response cap and `-token`/`AINE_TOKEN`, `-workspace`/`AINE_WORKSPACE` support).
- **Crypto & token hygiene:** Replaced bare `sha256.Sum256` passphrase derivation in `SecretBox` with PBKDF2-HMAC-SHA256 (`100,000` iterations, domain salt, preserving `enc:v1:` and direct 32-byte keys); removed the `time.Now()` fallback from `generateRandomHex` (fails closed on CSPRNG error); enforced `JWTSecret >= 32` bytes (`Config.Validate()` + fail-closed HS256 disable).
- **SVG & PII safety:** Tightened `/api/embed/svg` CSP to `default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:` with a `4096px` max canvas width; validated `fill`, `stroke`, `filter`, `clip-path`, `mask`, and `marker-*` `url(...)` references in `web/src/export/svgSanitize.ts`; expanded best-effort `ScrubPII` for `token=`, `authorization:`, `cookie:`/`set-cookie:`, and URL userinfo; redacted URL credentials in `ScrapeManager` `LastError` and `RabbitMQScraper` errors while preserving `*netguard.BlockedError`.

### Reliability, Parity & CI
- **Cycle DFS & scraper concurrency:** Ported `50,000` visits / `200` findings / `usedEdges` limits from `clientHeuristics.ts` into `backend/internal/domain/heuristics.go`; reused `http.Client`/`http.Transport` with a `16 MiB` body cap in `DockerScraper`; added `runMu.TryLock()` overlap guard and moved `ApplyBatch` inside the per-scraper timeout context in `ScrapeManager.RunAll`.
- **Webhooks:** Added bounded async queue (`64`) / worker pool (`8`), concurrent per-target fan-out (`8s` timeout per target, deterministic config-order first error), and optional `X-AINE-Signature-256` HMAC-SHA256 signing (`WebhookConfig.Secret`).
- **Go/TS parity & tests:** Excluded the 9 management UIs in `compose.go` to match `parseClientYaml.ts`, replaced naive substring env-host matching with delimiter-bounded `envValueMatchesHost`, added `List`/`*List` unwrapping to `ParseKubernetesYAML`, added `blast_radius_test.go` parity coverage, and added `scrape_runner_test.go`.
- **Developer experience & CI:** Replaced the hardcoded 27 test filenames in `web/package.json` with automatic discovery via `web/scripts/run-tests.mjs`; added `govulncheck@v1.1.4`, `npm audit --omit=dev --audit-level=high`, and `examples/` ↔ `backend/internal/ingest/showcase/` byte-parity checks to `.github/workflows/ci.yml`.

### Documentation & Positioning
- Refocused the top of `README.md` on living architecture maps and team ownership across 50+ services (`As-Is → To-Be` Planning Boards, structural risk checks, and leadership reporting without manual redrawing), explicitly noting that AINE works **100% standalone without Iris and without AI** and documenting legacy `Atlas` vs. optional `Iris` naming.
- Updated `docs/INFOSEC_BRIEF.md` audit action count (`15` → `36`) and wave hardening posture, synced `docs/SECURITY.md` (both backend and client cycle-DFS limits plus `v1.0.1` controls), and translated `docs/ROADMAP.md` to English.

## [1.0.0] - 2026-12-26

### Welcome to All In Eye (AINE) v1.0.0

**All In Eye (AINE)** is a lightweight, self-hosted, Docker-first interactive architecture and observability map for distributed systems — delivered as a **single Go 1.24 binary** with an embedded **pure-SVG React 19 UI** (**zero phone-home**, zero external CDN fonts, zero heavy graph libraries).

Hand-drawn diagrams go stale fast, and trace waterfalls hide how services actually share tables, caches, and topics. AINE turns running services, **PostgreSQL / MySQL / MongoDB** tables, **Kafka** topics, **RabbitMQ** queues, and normalized **Redis** key prefixes into a clean, container-grouped system map — overlaying live OTLP telemetry (traces, logs, errors, and RED metrics), unified team ownership, isolated planning boards, automated PR architecture diffs, and an AI-ready stdio MCP server.

### Try It in Under 60 Seconds

| 1. 1-Click Read-Only Playground | 2. Client-Side Browser Dropzone | 3. Interactive Demo Stack (Live OTLP) |
| :--- | :--- | :--- |
| Zero clone, zero outbound connections, ephemeral `:memory:` SQLite. Pre-loads 4 showcase architectures with warm telemetry, Release Diff, User Flows, and Iris drill-down. | Open AINE with **`?dropzone=1`** and drop `docker-compose.yml` or Kubernetes YAML locally. Parsed in a Web Worker with **0 bytes uploaded** and instant exports. | Launch AINE alongside a live OTLP trace generator (`-generate-demo-otlp`) to explore real-time ingestion, edge RED metrics, and planning boards. |

```bash
# Option 1: 1-line read-only Playground (always pass -e AINE_DB=:memory: with the container image)
docker run --rm -p 8080:8080 -e AINE_DB=:memory: ghcr.io/honestarchitector/aine:1.0.0 -playground

# Option 2: Hardened read-only Playground Compose stack
docker compose -f deploy/playground/docker-compose.playground.yml up -d

# Option 3: Full interactive demo with live OTLP traffic generator
docker compose -f docker-compose.demo.yml up --build
```

> [!IMPORTANT]
> The container image sets `ENV AINE_DB="/data/aine.db"` by default. Always pass **`-e AINE_DB=:memory:`** when running `-playground` in Docker so the server uses an ephemeral in-memory SQLite database instead of writing to disk.

### Highlights & Added Capabilities

#### 1-Click Live Read-Only Playground (`-playground`)
- **Single-flag showcase mode:** Start via `-playground`, `AINE_PLAYGROUND=1` (or `true`), or `playground: true` in `aine.yaml` to seed 4 embedded showcase workspaces (`ecommerce-outbox`, `fintech-k8s`, `monolith-migration`, `ai-streaming`) with warm in-memory telemetry, Release Diff snapshots, User Flows, and Iris code-level drill-down.
- **Ephemeral & zero-outbound by default:** Uses SQLite `:memory:` automatically when `-db` / `AINE_DB` / `ATLAS_DB` is unset, and forcibly disables `+ Connect`, pull scrapers, webhooks, the drift digest scheduler, TTL retention jobs, startup Compose/demo seeding, `OTLP/gRPC` (`:4317`), and the dedicated Prometheus `/metrics` listener.
- **Strict read-only `403` guard:** Evaluates both raw and `path.Clean`-normalized request paths to reject every non-`GET`/`HEAD`/`OPTIONS` request to `/api/*` and `/v1/*` plus sensitive reads (`/metrics`, `/scim`, `/api/tokens`, `/api/audit`, `/api/connect`, `/api/scrape`, `/api/users`, `/api/sessions`, `/api/invites`, `/api/auth/setup`, `/api/auth/login`, `/api/auth/logout`, `/api/auth/invites`, and draft presence/lock routes) with **`403 Forbidden`**.
- **Built-in abuse protection & hardened Compose:** Applies a default **`15 RPS` / `40 burst`** per-IP API rate limit when `security.rateLimitRps` is unset. Ships `deploy/playground/docker-compose.playground.yml` configured with `read_only: true`, `tmpfs: [/tmp]`, `cap_drop: [ALL]`, `no-new-privileges:true`, `pids_limit: 128`, `1.0` CPU, and `512M` memory limits.
- **Static read-only playground export & GitHub Pages deployment:** Adds `aine -export-static-playground <dir>` to export a deterministic, pre-redacted JSON/SVG showcase bundle from an ephemeral `:memory:` playground server (`index.json`, `workspaces/<id>.json`, `embed/<id>-{dark,light}.svg`), a static frontend API adapter (`npm run build:pages` / `web/src/api/staticPlayground.ts`, returning `403 read_only_playground` for mutating or unsupported endpoints), and the `.github/workflows/pages.yml` workflow for zero-backend, zero-database GitHub Pages / CDN hosting.

#### Client-Side Browser Dropzone (`?dropzone=1` / `?mode=dropzone`)
- **100% local, zero-upload parsing:** Open via `?dropzone=1`, `?mode=dropzone`, **`Sources ▾ → Local Browser Dropzone (0 bytes)`**, or **`Local Dropzone (Private)`** on the empty onboarding screen. Drops or pastes `.yml` / `.yaml` manifests (Docker Compose & Kubernetes YAML) into an isolated module **Web Worker** — **0 bytes sent over the network**, with all backend API calls and live polling paused.
- **Client-side safety guards:** Enforces a **`2,000 ms`** hard timeout (`worker.terminate()`), **`2 MiB`** per-file and combined limits, `400` pre-parse `---` marker cap, `1` Compose / `200` Kubernetes documents, depth `32`, `25,000` AST nodes, `32` aliases, and `50,000` estimated expanded nodes. Rejects cyclic references, nested aliases, and YAML `<<` merge keys; filters `__proto__`, `constructor`, and `prototype`.
- **Local Findings & sanitized exports:** Runs bounded client-side heuristic **Findings** (cycle DFS capped at `50,000` visits / `200` cycle findings) and exports sanitized **`SVG`**, **`PNG (2x)`**, and **`Mermaid`** diagrams (strips active/script/foreignObject/unsafe attributes in SVG and neutralizes directives/control characters in Mermaid).
- **Admin kill switch:** Disable via `?dropzone=0`, `?dropzone=false` (fail-closed even with duplicate `?dropzone=1` parameters), or `window.__AINE_DROPZONE_DISABLED__ = true`.

#### Calm Studio 2.0 UI & Interactive System Map
- **Focused `40px` TopBar & `⌘K` Command Palette:** Compact single-row **`40px`** TopBar paired with an instant **`⌘K`** Command Palette to jump to any service, resource, domain, or action (`+ Connect`, Dropzone, theme, exports, and more) without cluttering the canvas.
- **Unified Lens Switcher:** Cleanly switch between **`Map`**, **`Findings`** (with live count badge), **`Flows`**, and active **`Diff`** views from a single control group.
- **Docked `TelemetryDrawer` & Observability Hub:** Resizable bottom drawer displaying live OTLP Traces (**Show on Map** path highlighting), Logs, Error Inbox, edge RED metrics (`Avg/P95 Latency`, `RPS`, `Error Rate %`), and sanitized external deep-links (`http:` / `https:` only with `rel="noopener noreferrer"`).
- **Obstacle-aware orthogonal routing & edge halo:** Groups `PostgreSQL`, `MySQL`, `MongoDB`, `Redis`, `Kafka`, and `RabbitMQ` sub-resources inside container zones with obstacle-aware orthogonal connectors, edge halo separation for readability across crossings, automatic anti-spaghetti folding for private resources, Domain / Kubernetes Namespace folding, Activity Time Windows (`15m / 24h / 7d / All`) with ghost detection, and automatic LOD (`zoom < 0.45`).
- **WCAG AA Light & Dark themes with self-hosted fonts:** **Technical Blueprint Dark** and **Crisp Daylight Light** themes tuned for readable contrast, bundling **Inter** and **JetBrains Mono** locally via `@fontsource/*` with zero external font CDNs.

#### Service Ownership Foundation & Catalog Merging
- **Unified `Service.Owner` extraction:** Automatically resolves service ownership with consistent precedence across **Kubernetes** (`Deployments`, `StatefulSets`, `Service`, `Ingress`), **Docker Compose & Docker Scraper** (YAML map and `KEY=value` list labels), **OTLP** (HTTP JSON & Protobuf resource attributes), and **Client-Side Dropzone**.
- **`CODEOWNERS` & Backstage `catalog-info.yaml` imports:** Import via **`Sources ▾ → Import CODEOWNERS`**, **`Sources ▾ → Import Backstage catalog-info.yaml`**, `POST /api/ingest/codeowners` (last matching rule wins, `10,000`-line cap, linear-time `*`/`?` globs), or `POST /api/ingest/catalog` (single- or multi-document `kind: Component` import mapping `spec.owner`, `spec.system`, `spec.lifecycle`, and `metadata.links[]`).
- **Manual override lock (`ownerLocked`) & field-level catalog merge:** `PATCH /api/services/{id}/owner` (`16 KiB` cap, `128`-rune limit, `role: editor`) sets and locks a manual owner (displayed as **`Manual`** in the Inspector) so automated re-ingests and `CODEOWNERS` imports never overwrite it (report skipped entries in `skippedLocked`). Saving an empty string clears and unlocks it. Incoming batches only overwrite **non-empty** `ServiceCatalog` fields (`description`, `tier`, `repoUrl`, `runbookUrl`, `dashboardUrl`, `onCall`).

#### Manual `+ Connect` Infrastructure Wizard
- **3-step Smart Paste onboarding:** Attach read-only **PostgreSQL**, **Kafka**, **RabbitMQ**, and **Redis** sources directly from **`Sources ▾ → + Connect Infrastructure`** or **`⌘K`** — **Smart Paste → Live Probe (`≤ 3s`, capped at `5s`) → Attach** (pure-stdlib read-only probes; Redis uses `PING` and `INFO keyspace`, never `KEYS *`).
- **Shared `internal/netguard` SSRF guard:** Unified `SafeDialer` and `NewHTTPClient` shared between `+ Connect` scrapers and outbound webhooks — performs single DNS resolution with **literal-IP dialing** (DNS-rebinding defense), disables ambient HTTP proxies (`Proxy: nil`), restricts to `tcp`/`tcp4`/`tcp6`, blocks loopback/RFC1918/ULA/CGNAT by default (opt in via `connect.allowedCidrs` or `connect.allowPrivateNetworks: true`), and unconditionally blocks link-local, cloud metadata (`169.254.169.254`, `fd00:ec2::254`, `100.100.100.200`, `168.63.129.16`), multicast, reserved, and IPv6 transition ranges.
- **AES-256-GCM `SecretBox` encryption at rest:** Encrypts target credentials in `scrape_targets` with `enc:v1:<base64(nonce || ciphertext)>` and AEAD additional authenticated data bound to `workspace_id\x00target_id\x00kind` (`connect.encryptionKey` / `AINE_CONNECT_ENCRYPTION_KEY` / `connect.encryptionKeyFile`). Fails closed when `auth.enabled: true` without an encryption key unless `connect.allowPlaintextSecrets: true` is explicitly set.
- **Admin-only & kill switch:** `/api/connect/*` routes require `admin` role (`32 KiB` body cap, default `25` targets/workspace) and can be disabled entirely via `connect.enabled: false` (`AINE_CONNECT_ENABLED=false`).

#### Local Auth & Multi-User Planning Boards
- **Optional Local Auth (`auth.localAuth.enabled: true` / `AINE_LOCAL_AUTH=1`):** Pure Go stdlib **`PBKDF2-HMAC-SHA256`** password hashing (`600,000` iterations, PHC format, `16`-byte CSPRNG salt, constant-time compare, startup dummy hash, bounded CPU semaphore).
- **Server-side `HttpOnly` sessions & CSRF protection:** `aine_session` cookies (`HttpOnly`, `SameSite=Lax`, SHA-256 token digests stored in `user_sessions`) with absolute `sessionTtl` (`168h`), sliding `idleTtl` (`24h`), hourly pruning, and immediate session revocation on logout, disable, role/workspace change, password reset, or delete. Enforces **`X-AINE-CSRF: 1`** plus same-origin `Origin` / `Referer` validation on auth endpoints and session-authenticated mutations, alongside dedicated per-IP (`10 req/min`) and per-email (`5` failures / `15m`) rate limits.
- **First-admin bootstrap & single-use expiring invites:** Atomic `POST /api/auth/setup` for the first `admin` (`409 already_initialized` thereafter), strict `409 last_admin` protection, and SHA-256 hashed single-use invite links (`POST /api/users/invites`, `inviteTtl` default `72h`, max `168h`, `GET /api/auth/invites/{token}`, `POST /api/auth/invites/accept`). Reverse-proxy SSO stays strictly separated and never merges into local user accounts.
- **Multi-user Planning Boards:**
  - **Optimistic `revision` concurrency:** Stale saves, status changes, or restores return **`409 Conflict`** (`code: "revision_conflict"`) with **Reload** or **Fork** recovery so teammates never silently overwrite each other's changes.
  - **15s Presence Avatars & advisory Soft Edit Lock:** Single-node in-memory `BoardPresenceHub` powers **`15s`** presence heartbeats (`POST`/`DELETE /api/drafts/{id}/presence`) and advisory edit locks (`POST`/`DELETE /api/drafts/{id}/lock`, returning **`409 board_locked`** when contended; audited forced takeover/release). Bounded to `256` workspaces, `200` boards/workspace, `64` participants/board, `45s` presence TTL, and `90s` lock TTL.
  - **Canvas Comment Pins:** Optional finite `(x, y)` coordinates within `[-100000, 100000]` stored in non-clobbering transactional comment updates (`500` comments/draft, `4096` runes) without incrementing `revision`.

#### Weekly Architecture Drift Digest & In-UI Change Feed
- **In-UI Change Feed & Preview Modal:** Browse live topology drift and snapshot deltas in **`Explorer → Changes`**, open the **`Architecture Digest Preview`** modal via **`Preview Digest`**, and spot pending changes via the subtle drift indicator dot on **`Diff`**.
- **Opt-in scheduled weekly digests (`notifications.digest`):** Disabled by default (`enabled: false`). Runs at most **once per workspace per ISO week (`YYYY-Www`)** across HA replicas via `drift_digest_runs` with a partial unique index `idx_drift_digest_runs_sched_win` on `(workspace_id, schedule_window) WHERE schedule_window IS NOT NULL` (with an 8-day minimum retention floor).
- **Safe outbound delivery across 4 formats:** Sends allowlist-only, PII-scrubbed structural and finding deltas to **Slack**, **MS Teams**, **Telegram** (`MarkdownV2`, rune-safe truncation before escaping), and **Generic JSON** webhooks — with per-platform formatting/escaping, `sanitizeDispatchError` redaction (no leaked bot tokens or secret webhook URLs), `https` → `http` redirect blocking, and optional workspace allowlists.
- **Validated deep links & manual send controls:** `domain.ValidatePublicBaseURL` strictly validates `notifications.digest.publicBaseUrl` (never derived from `Host` / `X-Forwarded-Host`). Frontend validates `?workspace=...&diffFrom=...&diffTo=...` against `^[a-zA-Z0-9._:@/-]{1,128}$` with graceful fallback toasts for missing snapshots. `POST /api/drift/digest/send` enforces `admin` role, CSRF, `16 KiB` cap, single-flight `409 Conflict`, `60s` cooldown (`429` + `Retry-After`), and `drift.digest.send` audit logging.

#### Official GitHub Action (`action.yml` / `aine-pr-action`) & stdio MCP Server (`aine-mcp`)
- **Official GitHub Action (`HonestArchitector/All-In-Eye@v1` via `action.yml` & `deploy/ci/aine-pr-action.sh`):** Posts a single self-updating PR comment (`<!-- aine-pr-bot -->`) with a **Mermaid architectural diff diagram** (capped at `36` nodes / `60` edges), **2-hop Blast Radius table**, **affected teams** (`CODEOWNERS` & Backstage `catalog-info.yaml` enrichment), newly introduced **Findings**, and optional **Iris `facts.json`** code-level bindings.
- **Offline & Live Baseline Modes + CI Quality Gate:** Diffs 100% offline against the git base ref (`fetch-depth: 0`) or against a live AINE server (`aine-url` / `aine-token` / `workspace`). Exposes **16 optional inputs**, **9 step outputs** (`GITHUB_OUTPUT`), and **`fail-on-findings`** (`none` | `high` | `any`, exiting with code **`2`** after posting the PR comment). Includes zero `${{ }}` shell interpolation, HTTPS + `SHA256SUMS.txt` download verification, tarball entry validation, GitHub Enterprise Server (`github.api_url`) support, and a ready-to-include GitLab CI template (`deploy/ci/gitlab-aine-pr.yml`).
- **Stdio MCP Server (`aine-mcp`):** Speaks JSON-RPC over stdio (reading from `-url` / `AINE_URL` or directly from `-db` / `AINE_DB`) to expose live architecture context to AI coding assistants via 5 tools: `get_topology_summary`, `get_blast_radius`, `get_findings`, `get_service_architecture`, and `compare_releases`.

#### Core Discovery, Observability, Planning & Embed
- **Multi-source discovery:** `OTLP/HTTP` (JSON & `application/x-protobuf` + `gzip`) on `:8080/v1/traces`, `/v1/logs`, `/v1/metrics` and `OTLP/gRPC` (h2c) on `:4317` (including **Grafana Beyla eBPF**); `docker-compose.yml` & Kubernetes YAML ingest; pure-Go read-only pull scrapers for **Kafka**, **RabbitMQ**, **PostgreSQL**, **Docker**, and **Kubernetes API**; and **Iris `facts.json`** code-level service drill-down (`contracts/iris-facts.schema.json`).
- **Planning Boards, Flows & Embed:** Protected read-only Live Architecture with **Fork to Board** (`As-Is → To-Be`) and **Blank Board** modes, Undo/Redo, Auto-Layout, approval workflow (`draft → in_review → approved → archived`), version history with restore, hashed & scoped read-only share links with TTL (24-byte random tokens stored strictly as `sha256:` digests), step-by-step **User Flows** player with Markdown/Mermaid export, Release Diff snapshots, iframe embed (`/?embed=1`), and live server-side SVG (`GET /api/embed/svg`).

### Security & Release Hardening

- **PostgreSQL pull scraper TLS & `SCRAM-SHA-256`:** Pure-stdlib Wire Protocol v3 client supporting `disable`, `prefer` (default), `require`, `verify-ca`, and **`verify-full`** (recommended, TLS 1.2+) with CA/hostname verification and mandatory **`SCRAM-SHA-256`** server-signature verification (`4096`–`1,000,000` PBKDF2 iteration bounds).
- **YAML bomb DoS guard (`backend/internal/ingest/yaml_guard.go`):** Inspects raw `yaml.Node` ASTs without expanding aliases across Compose, Kubernetes YAML, and Backstage catalog imports (`2 MiB` body cap, `1` Compose / `200` K8s & catalog docs, max depth `32`, `25,000` AST nodes, `32` aliases, `50,000` expanded nodes).
- **OTLP cardinality limits & rate limiting:** Per-IP token buckets across **both** HTTP (`/v1/traces`, `/v1/logs`, `/v1/metrics` → `429`) and gRPC `:4317` (`RESOURCE_EXHAUSTED` before reading body), `32 MiB` decompressed gzip ceiling (header and magic-byte detection), and strict `RingBuffer`, `BatchAggregator`, and parser bounds (`5,000` spans/logs per request, `1,000` services/batch, `64` owners/resource, `32` ops/edge).
- **Expanded PII scrubber & privacy-first default:** Default **`telemetry.storeRawLogs: false`** strips log bodies and stacktraces and filters span/log attributes to a strict 29-key architectural allowlist. Drops `authorization`, `cookie`, `set-cookie`, and `url.query` headers unconditionally; masks SQL literals; and runs best-effort `ScrubPII` across PEM private keys, DSN credentials, JWTs, API keys/tokens (`sk_live_`, `sk-proj-`, `sk-ant-`, `ghp_`, `glpat-`, `xox*`, `AKIA`, `nat_`, etc.), key-value secrets, emails, Luhn-checked PANs, phones, SNILS/INN, and IPv4/IPv6 addresses — including on OTLP messaging/DB/peer/RPC topology labels.
- **Fail-closed `trustedProxyCidrs` & auth hardening:** Refuses to start if `auth.trustedProxyHeaders: true` with empty `trustedProxyCidrs`. Walks `X-Forwarded-For` right-to-left skipping trusted proxies (also honored for `clientIP()` when `auth.enabled: false`). Enforces `alg: "HS256"` and mandatory `exp` (plus optional `nbf`, `iss`, `aud`) on JWTs, SHA-256 hashed DB API tokens (`nat_...`), and `36` audited action strings in the append-only `audit_events` log.
- **Protected metrics & least-privilege runtime:** `GET /metrics` requires **`viewer` role** when `auth.enabled: true`, or runs isolated on a dedicated internal listener (`-metrics-addr` / `AINE_METRICS_ADDR` / `security.metricsAddr`). Ships non-root container user `10001:10001`, `npm ci` lockfile builds, hardened Kubernetes manifests (`deploy/k8s/aine-deployment.yaml`), and a Helm chart (`deploy/helm/aine/`) with default `NetworkPolicy`, optional `image.digest` pinning, and `automountServiceAccountToken: false`.
- **CI supply-chain, license & OSS hygiene gates:** Automated `.github/workflows/ci.yml` verifies permissive dependency licenses (`licenses` job: `license-checker-rseidelsohn` & `go-licenses/v2`) and OSS boundary/secret hygiene (`hygiene` job), paired with weekly `.github/dependabot.yml` updates for `docker`, `github-actions`, `gomod`, and `npm`.

### Release Artifacts

- **6 cross-platform static archives** (`CGO_ENABLED=0`, `-trimpath`, `-ldflags="-s -w"`), each bundling `aine`, `aine-pr`, `aine-mcp`, `LICENSE`, `NOTICE`, `README.md`, and `aine.example.yaml`, accompanied by **`SHA256SUMS.txt`**:
  - **Linux:** `amd64`, `arm64` (`.tar.gz`)
  - **macOS:** `amd64`, `arm64` (`.tar.gz`)
  - **Windows:** `amd64`, **`arm64`** (`.zip`)
- **Multi-arch Docker image (`ghcr.io/honestarchitector/aine:1.0.0`, `:1.0`, `:latest`):** `linux/amd64` and `linux/arm64` built with **SBOM** (`sbom: true`) and **provenance attestations** (`provenance: mode=max`).

### Documentation & Examples

- Comprehensive guides shipped alongside the release: [`README.md`](./README.md), [`docs/CONNECTING_SERVICES.md`](./docs/CONNECTING_SERVICES.md), [`docs/GITHUB_ACTION.md`](./docs/GITHUB_ACTION.md), [`docs/SECURITY.md`](./docs/SECURITY.md), [`docs/USER_AND_DEPLOY_GUIDE.md`](./docs/USER_AND_DEPLOY_GUIDE.md), [`docs/KUBERNETES_BEYLA.md`](./docs/KUBERNETES_BEYLA.md), [`docs/IRIS_SDK_CONTRACT.md`](./docs/IRIS_SDK_CONTRACT.md), [`docs/INFOSEC_BRIEF.md`](./docs/INFOSEC_BRIEF.md), [`docs/LICENSING_FAQ.md`](./docs/LICENSING_FAQ.md), and 4 showcase workspaces in [`examples/`](./examples/README.md).
