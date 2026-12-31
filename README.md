# All In Eye (AINE)

**Living architecture maps & design workbench for engineering leads and architects — see how 50+ services connect, which teams own them, and how your system evolves, in a single self-hosted binary.**

All In Eye (AINE) builds an interactive map of your services, **Kafka/RabbitMQ** topics & queues, **Redis** caches, **PostgreSQL/MySQL/MongoDB** tables, and **team ownership** (`CODEOWNERS`, `catalog-info.yaml`, and locked `Service.Owner` overrides). Spot structural risks (shared DB tables, cycles, blast radius), model changes on editable **`As-Is → To-Be` Planning Boards**, and track real progress (`Release Diff`, `Change Feed`, `aine-pr`, `Weekly Drift Digest`, and `SVG`/`PNG`/`Mermaid` exports) for leadership reports and presentations — **without redrawing diagrams by hand**. Built with a **single Go 1.24 binary** and a **pure SVG React 19 UI** (**zero phone-home**, zero heavy graph libraries, zero vendor lock-in).

> [!NOTE]
> **Works 100% standalone — no Iris and no AI required.** Model and annotate service architecture directly on Planning Boards or ingest Compose, Kubernetes YAML, OTLP, and pull scrapers without **Iris** (an optional static code analyzer). Likewise, **`aine-mcp`** is strictly an optional add-on for AI coding assistants, not a core requirement.

**Try AINE in under 60 seconds** — zero install, no `git clone`, and no cluster required:

| 1. 1-Click Live Browser Playground | 2. Browser Dropzone (`0` Bytes Uploaded) | 3. 1-Line Docker Self-Host |
| :--- | :--- | :--- |
| **[Open Live Playground →](https://honestarchitector.github.io/All-In-Eye/)** <br/> 100% static read-only bundle hosted on GitHub Pages (**zero backend, zero database, zero outbound network**). Explore all 4 showcase architectures (**E-Commerce Outbox**, **FinTech K8s**, **Monolith Migration**, **AI / RAG**) with telemetry, Release Diff, User Flows & Iris drill-down right in your browser. | **[Open Browser Dropzone →](https://honestarchitector.github.io/All-In-Eye/?dropzone=1)** <br/> Drop `docker-compose.yml` or Kubernetes YAML directly in your browser (or append **`?dropzone=1`** to any self-hosted instance). Parsed 100% locally in an isolated Web Worker — **0 bytes uploaded** — with instant `SVG`, `PNG (2×)`, and `Mermaid` exports. | Run the self-hosted container with an ephemeral `:memory:` DB, stream **`OTLP/HTTP`** & **`OTLP/gRPC`**, attach brokers via the **`+ Connect`** Smart Paste Wizard, or wire **`HonestArchitector/All-In-Eye@v1`** (`aine-pr`) into Pull Requests. |

```bash
docker run --rm -p 8080:8080 -e AINE_DB=:memory: ghcr.io/honestarchitector/aine:latest -playground
```

Open **`http://localhost:8080`** to run the same read-only 4-architecture showcase locally (or skip Docker completely with the **[1-Click Live Browser Playground](https://honestarchitector.github.io/All-In-Eye/)**). *(Read-only mode disables all write/admin APIs and outbound connections; see [Security Guide](./docs/SECURITY.md#read-only-live-playground-mode--playground).)*

![All In Eye (AINE) interactive architecture & observability demo](./docs/assets/demo.gif)

---

## Why All In Eye?

Engineering leads and architects managing dozens of services usually run into the same three gaps:

- **Diagrams go stale and ownership disappears** — Confluence and Miro charts drift out of date the week after a release, leaving no clear answer to *"which team owns this service, and what breaks if we change it?"*
- **Trace waterfalls obscure system structure** — APM and tracing tools help debug individual requests, yet hide shared database tables, distributed cycles, and growing cross-service coupling across 50+ services.
- **Planning and status reporting drift apart** — Architecture reviews happen without blast-radius context, and leads end up redrawing slides by hand for quarterly reviews and leadership updates.

**All In Eye connects the real system map, team ownership, future planning, and progress tracking in one place:**

1. **Living System & Ownership Map (Read-Only):** Automatically discover services, dependencies, and infrastructure sub-resources from `docker-compose.yml`, Kubernetes YAML, read-only pull scrapers, and OpenTelemetry/Grafana Beyla traffic — paired with real team ownership (`CODEOWNERS`, Backstage `catalog-info.yaml`, and locked `Service.Owner` overrides). Optional live edge **RED metrics** (`Avg/P95 Latency`, `RPS`, `Error Rate %`) and the in-map **Observability Hub** bring runtime health straight onto the same map.
2. **Evidence-Backed Structural Risks:** Surface objective architectural findings directly on the topology — **shared DB tables**, **distributed cycles**, **orphan topics/queues**, and **high blast radius** — before hidden coupling blocks releases or widens outages.
3. **Editable `As-Is → To-Be` Planning & Blank Design Boards:** Fork the read-only Live map into isolated planning boards — or start from a **Blank Board** and built-in pattern templates — to model and discuss real changes with review comments, approval statuses (`Draft → In Review → Approved`), and **`Board ↔ Board Diff`**. Works **100% without Iris**; edit and annotate nodes, containers, and edges directly on the board with Miro-style authoring gestures.
4. **Zero-AI Stress-Test, Chaos & Team Topologies:** Test architectural trade-offs right on the canvas with a deterministic, animated **Stress-Test & Chaos Simulator** (traffic particles, `KILL`/`UP`, `Kill AZ`, `+500ms`/`0ms`, bounded iterative resilience solver, Ramp-Up sparkline, and **Pin Baseline** `Before → After` deltas) and overlay **Team Topologies** ownership zones (`Stream-Aligned`, `Platform`, `Enabling`, `Complicated Subsystem`) with Conway's Law and Cognitive Load checks — **zero AI, zero backend load generators required**.
5. **Progress Tracking & Reporting Without Manual Redrawing:** See how the live system changes over time with **`Release Diff`**, the in-UI **`Change Feed`**, automated **`aine-pr`** Pull Request diffs, opt-in **`Weekly Drift Digest`** webhooks, and clean **`SVG` / `PNG (2×)` / `Mermaid`** exports ready for architecture reviews, leadership reports, and presentations.

*Optional extensions:* Connect **`Iris`** (`facts.json`) only when you want double-click code-level drill-down inside a service, and enable **`aine-mcp`** only when you want AI coding assistants to query live topology context. Neither is required to use AINE in full.

---

## How It Works

All In Eye merges multiple non-invasive inputs into a single normalized topology graph, keeping your Live map strictly read-only while powering observability, planning boards, CI/CD checks, and AI tools:

```mermaid
flowchart LR
    subgraph Inputs["Zero-Friction Discovery Sources"]
        OTLP["OpenTelemetry OTLP<br/>(HTTP :8080 / gRPC :4317)"]
        Beyla["Grafana Beyla (eBPF)<br/>Zero-Code Discovery"]
        YAML["Docker Compose &<br/>Kubernetes YAML"]
        Scrapers["Read-Only Pull Scrapers<br/>(Kafka, RabbitMQ, PG, Docker, K8s)"]
        Iris["Iris facts.json<br/>(Static Code Analysis)"]
    end

    subgraph Binary["All In Eye (AINE) — Single Go 1.24 Binary"]
        PII["PII Scrubber &<br/>Cardinality Normalizer"]
        Agg["Batch Aggregator<br/>+ Telemetry Ring Buffer"]
        DB["SQLite (Docker MVP)<br/>or PostgreSQL HA"]
    end

    subgraph Outputs["Interactive Map, Collaboration & Automation"]
        Live["Live System Map (Read-Only)<br/>+ Observability Hub & Findings"]
        Boards["Editable Planning Boards<br/>(As-Is -> To-Be & RFCs)"]
        PRBot["PR Architecture Bot<br/>(cmd/aine-pr)"]
        MCP["AI Assistant MCP Server<br/>(cmd/aine-mcp)"]
    end

    OTLP --> PII
    Beyla --> PII
    PII --> Agg
    Agg --> DB
    YAML --> DB
    Scrapers --> DB
    Iris --> DB

    DB --> Live
    Live -. "Fork to Board" .-> Boards
    DB --> PRBot
    DB --> MCP
```

> [!NOTE]
> **Naming & Backward Compatibility**
> - **Legacy `Atlas` names:** For v1.x backward compatibility, AINE continues to accept legacy HTTP headers (`X-Atlas-Workspace`, `X-Atlas-Token`) and `ATLAS_*` environment variable fallbacks (`ATLAS_ADDR`, `ATLAS_GRPC_ADDR`, `ATLAS_METRICS_ADDR`, `ATLAS_DB`, `ATLAS_COMPOSE`, `ATLAS_CONFIG`, `ATLAS_DEMO`, `ATLAS_GENERATE_DEMO_OTLP`). Prefer `AINE_*` variables for new deployments.
> - **`Iris` is optional, not another name for AINE:** **Iris** is a separate, optional companion static code analyzer that emits `facts.json` for double-click code-level service drill-down. All In Eye (AINE) runs completely standalone without Iris.

---

## Product Showcase

| Live Architecture (Dark) & Service Inspector | Observability Hub (OTLP Traces, Logs & Errors) |
| :---: | :---: |
| ![Live Architecture Dark](./docs/assets/live-dark.png) | ![Observability Hub](./docs/assets/observability-hub.png) |
| *Infrastructure containers rendered as clean zones with obstacle-aware orthogonal routing and live edge RED metrics.* | *Inspect failing OTLP traces, correlated logs, and error inbox items — then click **Show on Map** to highlight the exact broken path.* |

| Code-Level Service Drill-Down (Iris `facts.json`) | Isolated Planning Board (`As-Is → To-Be`) |
| :---: | :---: |
| ![Service Drill-Down](./docs/assets/service-drilldown.png) | ![Board Editor](./docs/assets/board-editor.png) |
| *Double-click a service to inspect Clean Architecture layers, internal modules, and exact DB/topic source bindings.* | *Fork Live into an editable board to model future services, track approval status, comment on nodes, or export to PNG/SVG/Mermaid.* |

| Objective Architectural Findings (Blast Radius) | Interactive User Flow Player (`1 → 2 → 3 → 4`) |
| :---: | :---: |
| ![Architectural Findings Overlay](./docs/assets/findings-overlay.png) | ![User Flow Player](./docs/assets/user-flow-player.png) |
| *Toggle **Findings** to highlight evidence-backed cross-service blast radius, shared DB tables, cycles, and orphan resources directly on the map.* | *Step through end-to-end business flows animated across services and brokers, then click **Export MD** for Markdown + Mermaid docs.* |

<details>
<summary>Crisp Daylight Light Theme (Live Traffic Flow)</summary>

![Live Architecture Light](./docs/assets/live-light.png)

</details>

---

## Real-World Scenarios

- **Architecture & Ownership Audit Across 50+ Services:** Ingest `docker-compose.yml`, Kubernetes YAML, `CODEOWNERS`, and Backstage `catalog-info.yaml` (or enable pull scrapers and OTLP) to map every service, shared database table, cache, and queue alongside its owning team (`Service.Owner`) — and toggle **Findings** to pinpoint shared tables, distributed cycles, and high blast radius.
- **Monolith Splits, Boundary Changes & Ownership Reorgs (`As-Is → To-Be`):** Fork the read-only Live map into an isolated **Planning Board** to model service decomposition, expanded service boundaries, or reassigned team ownership (`Draft → In Review → Approved`). Edit services directly and collect review comments on the canvas — with **zero dependency on Iris**.
- **Delivery Tracking & Leadership Reporting (No Manual Redrawing):** Compare releases and architecture snapshots with **`Release Diff`**, monitor live drift in the **`Change Feed`**, send opt-in **`Weekly Drift Digest`** summaries, enforce PR-level blast-radius checks with **`aine-pr`**, and export up-to-date **`SVG`**, **`PNG (2×)`**, or **`Mermaid`** diagrams straight into stakeholder reports and presentations.
- **Day-1 Onboarding & Incident Triage:** New engineers walk through interactive **User Flows** (`1 → 2 → 3 → 4`) instead of reading stale wikis. During incidents, teams spot rising `Error Rate %` and `P95 Latency` on map edges, open the **Observability Hub** to inspect failing OTLP traces and logs, and highlight the affected path directly on the topology — with deep-links to Grafana, Jaeger, and runbooks.
- **Optional Extensions (`Iris` & `aine-mcp`):** Add **`Iris`** (`facts.json`) if you want internal code-to-table/topic drill-down on double-click, or connect **`aine-mcp`** (stdio JSON-RPC) if you want AI coding assistants to query `get_topology_summary`, `get_blast_radius`, `get_findings`, `get_service_architecture`, and `compare_releases` before suggesting refactors.

---

## Key Capabilities

- **Clean, Scalable System Map (20–120+ Services):** Infrastructure containers (`PostgreSQL`, `MySQL`, `MongoDB`, `Redis`, `Kafka`, `RabbitMQ`) rendered as grouped zones with logical sub-resources inside, obstacle-aware orthogonal routing, Domain / Kubernetes Namespace folding, Activity Time Windows (`15m / 24h / 7d / All`) with ghost detection, automatic LOD (`zoom < 0.45`), `ETag` + `gzip`, and **Technical Blueprint Dark / Crisp Daylight Light** themes.
- **Multi-Source Discovery & Built-in Privacy:**
  - **OpenTelemetry & Grafana Beyla (eBPF):** `OTLP/HTTP` (JSON & `application/x-protobuf` + `gzip`) on `:8080/v1/traces`, `/v1/logs`, `/v1/metrics`, plus optional `OTLP/gRPC` (h2c) on `:4317` through an in-memory Batch Aggregator with built-in **PII Scrubbing** (emails, phones, JWTs, API keys).
  - **Declarative & Pure-Go Pull Scrapers:** `docker-compose.yml`, Kubernetes YAML/API, and read-only pull scrapers (`Kafka`, `RabbitMQ`, `PostgreSQL`, `Docker`, `Kubernetes`) with zero external driver bloat.
  - **Manual `+ Connect` Smart Paste Wizard:** Attach read-only **PostgreSQL**, **Kafka**, **RabbitMQ**, and **Redis** sources right from the UI (`Sources ▾ → + Connect Infrastructure` or `⌘K`) in 3 steps — **Smart Paste → Live Probe (≤ 3s) → Attach** — protected by a default-deny SSRF Guard (`internal/netguard`) and **AES-256-GCM** encrypted credentials at rest (see **[Security, Privacy & HA Guide](./docs/SECURITY.md#manual-infrastructure-connections--connect--ssrf-protection)**).
- **Blank Design Boards, System Design Presets & `Board ↔ Board Diff`:** Create standalone boards from scratch (`+ New Blank Board`) or fork the Live map (`Fork Live Architecture`) using native map styling, **13 architecture presets** across 6 behavioral archetypes (`entry`, `edge_cache`, `router`, `compute`, `datastore`, `broker`), **9 built-in pattern templates**, custom reusable Object & Team templates, AZ/sharding/replication metadata (`zone`, `shards`, `hotShardSkew`, `role: primary|replica`, `replication` edges), and side-by-side **`As-Is ↔ To-Be`** comparison (`Live ↔ Board`, `Board A ↔ Board B`, and `Release → Live` snapshots) with structural, heuristic (`SPOF`, `Hot Shard`, `Single-AZ`, `Retry`, `Timeout`, `Dual-Write`), and Breaking Point RPS deltas.
- **Miro-Style Canvas Authoring:** Drag from any node port to open the **Spawn & Connect** popover, resize containers with minimum-bounds clamping, drag non-service resources into or out of containers (auto-reparenting and auto-expanding bounds), configure scaling/zone properties and **Edge Resilience Policies** (`Circuit Breaker`, `Rate Limit`, `Retry Policy`, `Bulkhead`) right in the Inspector, and multi-select with `Shift+Click` or `Shift+Drag` to reveal the floating **Bulk Action Bar** (`Save Template`, `Assign to Team…`, `Delete`, `Clear`).
- **Animated Stress-Test & Chaos Simulator (Zero-AI):** Deterministic educational load model powered by a **bounded multi-pass iterative solver** (`5` passes max) with animated SVG traffic particles, hover path emphasis, pulsing critical/degraded halos, utilization bars, compact edge resilience pills (`CB`, `RL`, `RT`/`RT0`, `BH`, `SHED`, `TIMEOUT`, `BH FULL`, and dashed red **`CB OPEN`**), on-canvas hover chaos buttons (`KILL` / `UP`, `+500ms` / `0ms`), **Zone Failure chaos (`Chaos: Kill AZ`)**, interactive RPS slider + quick presets (`100`–`5k`), clickable Ramp-Up sparkline with playback speed (`0.5×` / `1×` / `2×`), and **`Pin Baseline`** (`Before → After` comparison). `AI Brief` UI buttons are removed to keep the core 100% Zero-AI; headless formatter helpers remain exported from the SDK for optional AI/MCP workflows.
- **Team Topologies & Conway's Law Mode:** Draw `Stream-Aligned`, `Platform`, `Enabling`, and `Complicated Subsystem` ownership zones directly on the map (`+ Lasso Team` or `Shift+Drag`) and drag zone corner handles to resize and reassign members. Routes `X-as-a-Service`, `Collaboration`, and `Facilitating` links around nodes and pills while surfacing cross-team shared DBs, high cross-team coupling, and objective Cognitive Load counts.
- **Objective Architectural Findings (No Subjective Grades):** Toggleable cross-service findings backed by factual evidence — **Shared DB Tables**, **Orphan Topics/Queues**, **Distributed Cycles**, and **High Blast Radius** — alongside a lightweight **Service Catalog**.
- **Embeddable & Shareable Everywhere:** Safe iframe embed (`/?embed=1`), live server-side SVG (`GET /api/embed/svg`) for READMEs/Backstage/Confluence, read-only board share links with TTL, **`PNG (2x)` / `SVG` / `Mermaid`** exports, and Slack/MS Teams/Telegram/Generic drift & review webhooks.
- **Weekly Architecture Drift Digest & In-UI Change Feed:** Opt-in neutral, factual weekly summaries sent to **Slack**, **MS Teams**, **Telegram**, or **Generic JSON** webhooks (see `notifications.digest` in [`aine.example.yaml`](./aine.example.yaml)). Inside the UI, browse recent live drift and snapshot deltas in **`Explorer → Changes`**, open the **Architecture Digest Preview** modal via **`Preview Digest`**, spot pending changes via the subtle drift indicator dot on **`Diff`**, and share validated deep links (`?workspace=...&diffFrom=...`) with zero TopBar clutter.
- **Local Auth & Multi-User Planning Boards:** Optional opt-in Local Auth (`auth.localAuth.enabled: true` or `AINE_LOCAL_AUTH=1`) with first-admin bootstrap, single-use expiring invite links, `PBKDF2-HMAC-SHA256` hashing, CSRF-protected `HttpOnly` sessions, and **Multi-user Boards Phase 1** (live presence avatars, advisory soft edit locks, optimistic `revision` conflicts with **Reload / Fork**, and non-clobbering canvas comment pins).
- **Production-Hardened Out of the Box:** Non-root Docker image (`10001:10001`), CORS & embed allowlists, Security Headers, per-IP Rate Limiter, SHA-256 hashed DB API tokens, immutable Audit Log, `/healthz`, `/readyz`, `/metrics` (Prometheus), `log/slog` JSON logs, PostgreSQL HA Leader Election (`pg_try_advisory_lock`), versioned migrations, and Retention/TTL cleanup.

---

## Design Workbench: Blank Boards, Stress-Test & Team Topologies

Beyond live discovery, AINE includes a **100% deterministic, Zero-AI architecture workbench** where teams design greenfield systems from scratch, validate failure modes before writing code, map team boundaries, and compare `As-Is ↔ To-Be` options directly on the same SVG canvas.

```mermaid
flowchart LR
    Start["Live Map Fork or<br/>+ New Blank Board"] --> Author["Miro-Style Authoring<br/>(Spawn & Connect, Templates,<br/>Resize, Reparent, Bulk Bar)"]
    Author --> Stress["Stress-Test & Chaos<br/>(RPS Slider, Ramp-Up,<br/>KILL / +500ms, Pin Baseline)"]
    Author --> Teams["Team Topologies<br/>(Lasso Zones, XaaS / Collab /<br/>Facilitating, Conway & Load)"]
    Stress --> Diff["Board <-> Board Diff<br/>(Nodes, Findings &<br/>Breaking Point RPS Delta)"]
    Teams --> Diff
```

| Blank Design Board (Authoring & Inspector) | Animated Stress-Test & `Pin Baseline` | Team Topologies (`XaaS`, `Collab`, `Facilitating`) |
| :---: | :---: | :---: |
| ![Blank Design Board Authoring](./docs/assets/blank-board-authoring.png) | ![Animated Stress-Test and Chaos Mode](./docs/assets/stress-test-mode.png) | ![Team Topologies Mode](./docs/assets/team-topologies-mode.png) |
| *Resilient 3rd-Party board with compact edge resilience pills (`CB`, `RL`, `RT`, `BH`), `AZ-A` / `×2` node badges, and the progressive-disclosure **Resilience Policy** edge inspector.* | *Same board under `Kill Node` chaos: `External Payment API` is `KILLED`, triggering the dashed red **`CB OPEN`** stroke and routing traffic via the green **`fallback`** edge to `Payment DLQ`, with `Auto-swept` Ramp-Up, `Kill AZ` selector, and single-line **`Regressed`** baseline strip.* | *Colored team zones with corner resize handles, obstacle-aware `XaaS`/`Collab`/`Facilitating` arcs, and the Interactions panel.* |

### Blank / Design Boards, System Design Presets & Reusable Templates

- **Standalone Design Boards:** Opening AINE without a live system connected surfaces **4 featured starter templates** first (`Show all 9 templates` expands the full list) alongside live connect/import actions and **`+ Blank Board`**; empty standalone boards also show those 4 templates when palette restrictions are unset. You can also choose **`+ New Blank Board`** from the top-left board switcher (no live telemetry or cluster required) or **`Fork Live Architecture`** to branch from your current system map. Standalone boards share the exact native card, container, and obstacle-aware orthogonal routing style of the main map, and support full JSON import/export (`Import Board (.json)`).
- **13 Architecture Presets (`P` & `⌘K`):** Insert pre-configured system design components grouped across 5 layers (`Edge`, `Routing`, `Compute`, `Storage`, `Async`) and 6 behavioral archetypes (`entry`, `edge_cache`, `router`, `compute`, `datastore`, `broker`): `Client / Browser`, `CDN / Edge Cache`, `Load Balancer`, `API Gateway`, `Rate Limiter`, `Background Worker`, `Cron / Scheduler`, `Object Storage (S3)`, `Search / Elasticsearch`, `OLAP / ClickHouse`, `CDC / Stream Pipeline`, `Dead Letter Queue (DLQ)`, and `External 3rd-Party API`. Assign **`AZ`**, **replicas (`×N`)**, **shards (`Nsh`)**, **hot-shard skew**, **read ratio**, and **`primary`/`replica`** roles in the **Inspector**.
- **9 Built-In Pattern Templates (`T`):** Drop ready-made architectural fragments without overlapping existing objects:
  - **Core Patterns:** `Microservice + PG + Redis`, `Transactional Outbox + Kafka`, `API Gateway + BFF + 2 Services`, `Event-Driven Saga`
  - **System Design & Failover:** `High-Load Web (CDN + LB + Read Replica)`, `CQRS + Search + OLAP Pipeline`, `Multi-AZ Active-Active Failover`
  - **Resilience Patterns:** `Resilient 3rd-Party (RateLimit + CB + DLQ)`, `Transactional Outbox + CDC (Zero Dual-Write)`
- **Custom User Templates (`My Templates` & Team `Presets`):** Save an entire board or a **multi-selected fragment** (`Save Template` in the Bulk Action Bar) as a reusable Object Template with coordinates normalized to `(0, 0)` and automatic ID remapping on insert. In **Teams** mode, save and reapply portable Team Topologies presets under **`Presets`** (matched by case-insensitive service and resource names).

### Miro-Style Canvas Authoring

| Gesture / Control | What It Does |
| :--- | :--- |
| **Drag-Port-to-Spawn** | Drag a connection from any node port onto empty canvas space to open the **Spawn & Connect** popover (`Service`, `Table`, `Topic`, `Queue`, `Cache`, `PostgreSQL`, `Redis`, `Kafka` — filtered by `allowedPalette` when embedded). Dropping creates the object and wires an inferred edge automatically. |
| **Container Resize Handle** | Drag a container's bottom-right corner handle to resize it; minimum bounds clamp automatically so child nodes are never clipped. |
| **Drag-to-Reparent** | Drop any non-service resource node (`table`, `topic`, `queue`, `cache`, `endpoint`, `database`) into a container to attach it (auto-expanding container bounds if needed) or drag it outside to detach. `service` nodes keep their container unchanged. |
| **`Shift+Click` / `Shift+Drag` Multi-Select** | Hold `Shift` and click draft objects — or drag a marquee box on the canvas (normal drag remains pan) — to select multiple items. When 2+ items are selected, the floating **Bulk Action Bar** appears with **`Save Template`**, **`Assign to Team…`** (when teams exist), **`Delete`**, and **`Clear`**. Moving any selected item drags the whole group without double-shifting child resources inside selected containers. |

<details>
<summary>Board Editor Keyboard Shortcuts</summary>

| Key | Tool / Action |
| :---: | :--- |
| `V` | Select & Move (Pan) |
| `S` | Place Service |
| `G` | Place Container / Group (`PostgreSQL`, `Kafka`, `Redis`, `RabbitMQ`, `MySQL`, `MongoDB`, `HTTP / External`, `Domain`) |
| `R` | Place Resource (`Table`, `Topic`, `Queue`, `Cache`, `Endpoint`, `Database`) |
| `C` | Connect nodes (or drag from any node port) |
| `N` | Place Architectural Note |
| `M` | Drop Comment Pin *(on collaborative boards)* |
| `P` | Open Architecture Components palette (13 system design presets) |
| `T` | Open Pattern Templates & `My Templates` popover |
| `Ctrl+Z` / `Ctrl+Shift+Z` | Undo / Redo *(also `Ctrl+Y`)* |
| `Esc` | Deselect / close active popover |

</details>

### Interactive & Animated Stress-Test & Chaos Simulator (Zero-AI)

Toggle **`Stress`** in the top lens bar to run a deterministic **educational / estimated load model** directly in the browser — built to surface architectural trade-offs (`readWriteRatio`, `Cold Start` / thundering herd, `Retry Storm` amplification, and broker `Queue Consumer Lag`) without pretending to replace production load testing (k6/Locust).

- **Live Traffic & Resilience Visualization:** Animated SVG `<animateMotion>` particles scale in count and speed with edge RPS (pausing when a circuit breaker trips), paired with **hover path emphasis** (dimming unrelated edges when hovering a node), **pulsing critical/degraded halos**, card **utilization bars**, compact node badges (`AZ`, `×N`, `Nsh`, `RO`), `KILLED` hatching, inline `+ms` latency spike badges, and single compact edge pills (`CB`, `RL`, `RT`/`RT0`, `BH`, `SHED`, `TIMEOUT`, `BH FULL`, and dashed red **`CB OPEN`**). *(Respects `prefers-reduced-motion`.)*
- **On-Canvas & Zone Chaos Controls:** Hover any node in Stress mode to trigger **`KILL` / `UP`** (simulate outage & cascade) or **`+500ms` / `0ms`** (inject/clear a latency spike) without leaving the canvas, or select an Availability Zone under **`Chaos: Kill AZ`** to fail every node and resource in that zone simultaneously.
- **Interactive Controls & Iterative Resilience Solver:** Switch between **Instant** and **Ramp-Up** modes; configure per-edge **Circuit Breaker** (`fail_fast` | `degraded_ok`), **Rate Limit**, **Retry Policy** (with retry budget), and **Bulkhead** policies evaluated by a bounded multi-pass fixed-point solver (`5` passes max); scrub the **Load** RPS slider or type exact `step={1}` values (with quick presets `100`–`5k`); tweak `R/W` ratio, **Cold Start**, and **Retry Storm**; jump straight to the estimated **Breaking Point RPS**; or click **Ramp-Up sparkline bars** to scrub frames with **`0.5×` / `1×` / `2×`** playback speed. Click bottleneck or cascade chips (`↳ node`) to focus affected nodes.
- **`Pin Baseline` (`Before → After` Loop):** Click **`Pin Baseline`** (then **`Re-pin`** / **`Unpin`**) to lock the current run's Breaking Point RPS, Max P95 Latency, Max Error Rate, and status. Edit your board, then view live deltas and an automatic **`Improved` / `Regressed` / `Same`** verdict in the single-line comparison strip.

> [!NOTE]
> **100% Zero-AI core:** All **`AI Brief`** UI buttons have been removed from the Stress-Test and Team Topologies panels so every interactive control stays strictly deterministic with zero LLM dependency. Headless text formatter helpers (`formatStressBriefForAI`, `formatTeamTopologiesBriefForAI`, `formatChallengeResultForAI`) remain exported from the SDK for optional AI/MCP workflows.

### Team Topologies & Conway's Law Mode

Toggle **`Teams`** in the top lens bar to visualize organizational ownership alongside system architecture:

- **4 Team Types & 3 Interaction Modes:** Group services and resources into **`Stream-Aligned`**, **`Platform`**, **`Enabling`**, and **`Complicated Subsystem`** zones, and connect them with **`Collaboration`**, **`X-as-a-Service`**, and **`Facilitating`** interactions routed around nodes, edge pills, and overlapping zones.
- **Direct Canvas Authoring:** Click **`+ Lasso Team`** (or hold **`Shift+Drag`** on the canvas in Teams mode) to enclose nodes and create a team straight from the popover. Drag the **corner resize handle** of any team zone to resize its boundary and automatically reassign enclosed services and resources.
- **Conway's Law & Cognitive Load (`Conway & Load` tab):** Surface **Cross-Team Shared DBs**, **High Cross-Team Coupling** mismatches (clicking a finding focuses the affected node or team), and objective **Cognitive Load** counts (`Svcs`, `Res`, and `X-Team Deps` with outgoing `↗` / incoming `↙` split). Use **`Sync from Owners`** when `CODEOWNERS` or Backstage `catalog-info.yaml` metadata is present.

### `Board ↔ Board Diff` (`As-Is ↔ To-Be`)

Open **`Diff`** in the top bar to compare any two states under **`Compare Boards / Live`** — **`Live ↔ Board`**, **`Board A ↔ Board B`**, or **`Release → Live`** snapshots — with a one-click swap control and a quick `Live → <Board>` shortcut. Diff mode highlights added, removed, and unchanged nodes/edges on the canvas while summarizing deltas for **Shared DB Tables**, **Distributed Cycles**, **Orphan Resources**, conditional system-design & resilience findings (**`SPOF`**, **`Hot Shard`**, **`Single-AZ`**, **`Retry`**, **`Timeout`**, **`Dual-Write`**), and estimated **`BP RPS (est.)`**.

---

## Service Ownership & Catalog Metadata

All In Eye unifies service ownership across every discovery source so every node on the map points to a real team — with **manual overrides locked** against automated churn and **field-level catalog merging** so partial imports never wipe existing links, tier, description, or on-call details.

### Owner Precedence by Source

| Source | Exact Keys Checked (Highest → Lowest Precedence) | Notes |
| :--- | :--- | :--- |
| **Manual Override** *(UI / API)* | `PATCH /api/services/{id}/owner` (`{"owner": "..."}`) | Sets `ownerLocked: true` (shown as **`Manual`** in the Inspector). Protected from automated re-ingest and `CODEOWNERS` until cleared. |
| **Kubernetes** *(Deployments & StatefulSets)* | `annotations["aine.dev/owner"]` → `labels["aine.dev/owner"]` → `labels["owner"]` → `labels["team"]` → `labels["app.kubernetes.io/part-of"]` → `metadata.namespace` | Standalone `Service` objects check `annotations["aine.dev/owner"]`, then the shared label list below, then `metadata.namespace`. `Ingress` objects fall back to `metadata.namespace`. |
| **Docker Compose & Docker Scraper** | `aine.dev/owner` → `owner` → `team` → `com.aine.owner` → `org.opencontainers.image.authors` → `app.kubernetes.io/part-of` | Works with both YAML map and `KEY=value` list label formats. Also reads `aine.dev/description`, `aine.dev/tier`, `aine.dev/repo` / `backstage.io/source-location`, `aine.dev/runbook`, `aine.dev/dashboard`, and `aine.dev/oncall`. |
| **OTLP** *(HTTP JSON & Protobuf)* | `service.owner` → `aine.dev/owner` → `owner` → `team` → `service.team` → `k8s.namespace.name` | Read from OTLP resource attributes on `/v1/traces` (HTTP & gRPC). |
| **`CODEOWNERS`** *(GitHub / GitLab)* | Last matching rule wins (`POST /api/ingest/codeowners`) | Matches existing service names/IDs with linear-time `*` / `?` globs; joins multiple owners with `, `. Skips services where `ownerLocked: true` and reports them in `skippedLocked`. |
| **Backstage `catalog-info.yaml`** | `spec.owner` → `metadata.annotations` (`aine.dev/owner` → `owner` → `team` → `com.aine.owner` → `org.opencontainers.image.authors` → `app.kubernetes.io/part-of`) | Imports `kind: Component` entities. Simplifies refs like `group:default/payments-team` → `payments-team` (`group:fin/payments` → `fin/payments`). Maps `spec.system` → domain, `spec.lifecycle` → tier, and `metadata.links[]` (`runbook`, `dashboard`, `repo`/`source`). |

> [!TIP]
> **Field-level `ServiceCatalog` merge:** When a service already has catalog metadata, incoming batches only overwrite **non-empty** fields (`description`, `tier`, `repoUrl`, `runbookUrl`, `dashboardUrl`, `onCall`). Updating a service's `tier` from a container label will not erase an existing runbook URL or on-call handle.

### Web UI & Quick API Examples

- **In the UI:** Import files via **`Sources ▾ → Import CODEOWNERS`** or **`Sources ▾ → Import Backstage catalog-info.yaml`**. To override or unlock an individual service, click it and use **`Owner → Edit`** in the Inspector panel.
- **Via API** *(requires `editor` role when `auth.enabled: true`)*:

```bash
# 1. Import CODEOWNERS rules for existing services in the workspace (last match wins)
curl -sf -X POST "http://localhost:8080/api/ingest/codeowners" \
  -H "Authorization: Bearer $AINE_EDITOR_TOKEN" \
  -H "X-Atlas-Workspace: default" \
  --data-binary @.github/CODEOWNERS

# 2. Import single- or multi-document Backstage catalog-info.yaml
curl -sf -X POST "http://localhost:8080/api/ingest/catalog" \
  -H "Authorization: Bearer $AINE_EDITOR_TOKEN" \
  -H "X-Atlas-Workspace: default" \
  --data-binary @catalog-info.yaml

# 3. Manually set and lock a service owner (max 128 characters)
curl -sf -X PATCH "http://localhost:8080/api/services/svc:payments/owner" \
  -H "Authorization: Bearer $AINE_EDITOR_TOKEN" \
  -H "X-Atlas-Workspace: default" \
  -H "Content-Type: application/json" \
  -d '{"owner": "payments-team"}'

# 4. Save an empty string to clear and unlock the owner for automated re-ingest
curl -sf -X PATCH "http://localhost:8080/api/services/svc:payments/owner" \
  -H "Authorization: Bearer $AINE_EDITOR_TOKEN" \
  -H "X-Atlas-Workspace: default" \
  -H "Content-Type: application/json" \
  -d '{"owner": ""}'
```

---

## Quick Start

### Option A: 1-Click Live Browser Playground or 1-Line Docker Run

Explore all 4 showcase architectures (**E-Commerce Outbox**, **FinTech K8s**, **Monolith Migration**, and **AI / RAG**) with warm telemetry, Release Diff snapshots, User Flows, and Iris code-level drill-down — no clone or setup required:

- **In your browser (zero backend, zero DB):** Open the **[1-Click Live Browser Playground](https://honestarchitector.github.io/All-In-Eye/)** — a 100% static read-only bundle hosted on GitHub Pages (CDN-ready, zero outbound connections).
- **In Docker (self-hosted, ephemeral `:memory:` DB):**

```bash
docker run --rm -p 8080:8080 -e AINE_DB=:memory: ghcr.io/honestarchitector/aine:latest -playground
```

Open **`http://localhost:8080`**.

> [!IMPORTANT]
> The container image sets `ENV AINE_DB="/data/aine.db"` by default. Always pass `-e AINE_DB=:memory:` for an ephemeral in-memory playground (otherwise the server logs a warning and writes to the persistent path).

For a hardened public-facing or shared deployment, use [`deploy/playground/docker-compose.playground.yml`](./deploy/playground/docker-compose.playground.yml), which enforces `read_only: true`, `tmpfs: [/tmp]`, `cap_drop: [ALL]`, `no-new-privileges:true`, `pids_limit: 128`, CPU/memory caps (`1.0` CPU / `512M`), and `AINE_DB=:memory:`:

```bash
docker compose -f deploy/playground/docker-compose.playground.yml up -d
```

### Option B: Interactive Docker Demo (With Live OTLP Generator)

```bash
docker compose -f docker-compose.demo.yml up --build
```

Open **`http://localhost:8080`** in your browser. The demo stack starts AINE alongside a live OTLP trace generator (`-generate-demo-otlp`) so you can immediately explore the Live map, Observability Hub, Service Drill-Down, User Flows, and Planning Boards.

### Option C: Explore 4 Realistic Showcase Workspaces (From Source)

Load four complete, multi-service reference architectures (**E-Commerce Outbox**, **FinTech K8s + Cloud**, **Monolith-to-Microservices Migration**, and **AI Data Streaming / RAG**) into separate workspaces:

```bash
# Start AINE locally
cd backend && go run ./cmd/aine -addr :8080

# In a second terminal (macOS / Linux):
./examples/load-examples.sh

# Or on Windows (PowerShell):
.\examples\load-examples.ps1
```

See [`examples/README.md`](./examples/README.md) for the full walkthrough of each workspace.

### Option D: Connect Your Own Services

Ready to point your own apps, Docker Compose stack, Kubernetes cluster, or brokers at AINE? Follow the step-by-step **[Connecting Services & Infrastructure Guide](./docs/CONNECTING_SERVICES.md)**.

### Option E: Local Browser Dropzone (0 Bytes Uploaded)

Want to visualize a `docker-compose.yml` or Kubernetes YAML manifest without ingesting anything into a server? Open the hosted **[Browser Dropzone](https://honestarchitector.github.io/All-In-Eye/?dropzone=1)** directly, append **`?dropzone=1`** (or **`?mode=dropzone`**) to your self-hosted AINE instance, select **`Sources ▾ → Local Browser Dropzone (0 bytes)`**, or click **`Local Dropzone (Private)`** on the empty onboarding screen.

- **100% client-side:** Drop or paste `.yml` / `.yaml` manifests (up to `2 MiB`) to parse them locally inside an isolated Web Worker — **0 bytes sent to any server** and zero backend API calls while in Dropzone mode.
- **Instant map & exports:** Explore the interactive architecture map, inspect local heuristic **Findings**, and export sanitized **`SVG`**, **`PNG (2×)`**, or **`Mermaid`** diagrams.
- **Admin kill switch:** Append `?dropzone=0` (or `?dropzone=false`, or set `window.__AINE_DROPZONE_DISABLED__ = true`) to disable Dropzone access. See **[Security, Privacy & HA Guide](./docs/SECURITY.md#client-side-browser-dropzone)** for full parser and export safeguards.

### Pre-Built Binaries & Container Releases

Every tagged release publishes verified artifacts with zero compilation needed:

- **Cross-platform static archives (GitHub Releases):** `linux`, `darwin`, and `windows` × `amd64` and `arm64` (`.tar.gz` on Linux/macOS, `.zip` on Windows), each bundling `aine`, `aine-pr`, and `aine-mcp` alongside **`SHA256SUMS.txt`**.
- **Multi-arch container images (`ghcr.io/honestarchitector/aine:latest`):** `linux/amd64` and `linux/arm64` images built with **SBOM** (`sbom: true`) and **provenance attestations** (`provenance: mode=max`).

<details>
<summary>Local Development & Building the Single Embedded Binary</summary>

```bash
# 1. Backend (Go 1.24+)
cd backend
go test ./...
go run ./cmd/aine -demo -addr :8080 -grpc-addr :4317

# 2. Frontend (Node 22+)
cd web
npm install
npm test
npm run dev
```

To build the production UI and embed it directly into the single Go binary:

```bash
cd web && npm run build
cd ../backend && go build -o aine ./cmd/aine
```

</details>

---

## GitHub Action (PR Architecture Impact)

Review architectural diffs, 2-hop blast radius, affected teams (`CODEOWNERS` / Backstage `catalog-info.yaml`), and new structural findings directly on every Pull Request — with zero server required in offline git-baseline mode:

```yaml
permissions: { contents: read, pull-requests: write }
steps:
  - uses: actions/checkout@v4
    with: { fetch-depth: 0, persist-credentials: false }
  - uses: HonestArchitector/All-In-Eye@v1
```

See the **[GitHub Action Guide (`docs/GITHUB_ACTION.md`)](./docs/GITHUB_ACTION.md)** for full inputs, outputs, live baseline mode, CI quality gates (`fail-on-findings`), security hardening, and GitLab CI support.

---

## Documentation Map

| Guide | What You'll Learn |
| :--- | :--- |
| **[GitHub Action (PR Architecture Bot)](./docs/GITHUB_ACTION.md)** | Copy-paste workflow for Mermaid PR diffs, 2-hop blast radius, affected teams, ownership enrichment, CI quality gates (`fail-on-findings`), standalone `aine-pr` CLI, and GitLab CI. |
| **[Connecting Services & Infrastructure](./docs/CONNECTING_SERVICES.md)** | **Start here to connect your stack:** Decision tree + copy-paste configs for OTLP/Beyla, Docker Compose, Kubernetes YAML, Read-Only Pull Scrapers (`Kafka`, `RabbitMQ`, `PostgreSQL`, `Docker`, `K8s`), Redis/MySQL/MongoDB discovery, Iris `facts.json`, and Editable Boards. |
| **[User Guide & Deployment Plan](./docs/USER_AND_DEPLOY_GUIDE.md)** | Day-to-day UI walkthrough, Docker MVP → PostgreSQL HA → Kubernetes Helm deployment, `aine-pr` CI Bot, and `aine-mcp` setup. |
| **[Kubernetes & Grafana Beyla Setup](./docs/KUBERNETES_BEYLA.md)** | Zero-code eBPF service discovery in Kubernetes clusters using Grafana Beyla DaemonSets streaming OTLP into AINE. |
| **[Iris Code Facts Contract (`facts.json`)](./docs/IRIS_SDK_CONTRACT.md)** | Schema specification and CI integration guide for enabling double-click Code-Level Service Drill-Down. |
| **[Security, Privacy & HA Guide](./docs/SECURITY.md)** | Auth & RBAC (`aine.yaml`), reverse-proxy SSO, API tokens, PII scrubbing, rate limiting, audit logs, PostgreSQL HA leader election, and retention TTL. |
| **[InfoSec & Procurement Brief](./docs/INFOSEC_BRIEF.md)** | 1-page CISO/security summary covering data boundaries, outbound posture, best-effort PII scrubbing, hardening controls, and Enterprise compliance additions. |
| **[Licensing FAQ (AGPL v3.0)](./docs/LICENSING_FAQ.md)** | Scenario matrix, §13 network copyleft Q&A, OSS vs. Enterprise boundary, and verified third-party dependency license summary. |
| **[Architecture & Layer Boundaries](./ARCHITECTURE.md)** | Internal Go backend & React 19 SVG frontend architecture, storage layer, and design principles. |
| **[Showcase Examples](./examples/README.md)** | Four ready-to-load reference projects covering 100% of AINE's features. |
| **[Roadmap](./docs/ROADMAP.md)** & **[Changelog](./CHANGELOG.md)** | Upcoming milestones and full release history. |

---

## Licensing & Self-Hosted Enterprise

All In Eye (AINE) follows a transparent dual-licensing Open-Core model:

- **OSS Core (`All-In-Eye`):** Licensed under **GNU AGPL v3.0** — free for internal self-hosted use with all core map, OTLP/Beyla, pull scraper, planning board, PR Bot, and stdio MCP features included.
- **Self-Hosted Enterprise:** Commercial license (no AGPL copyleft obligations) adding native OIDC JWKS (`RS256`/`ES256`), SCIM 2.0, PostgreSQL Row-Level Security (RLS), Multi-Cluster Federation, Cloud Managed Scrapers (AWS/GCP/Azure), Remote HTTP/SSE MCP, offline Ed25519 licensing (zero phone-home), Air-gapped bundle, Iris SDK integration, and SLA support.
