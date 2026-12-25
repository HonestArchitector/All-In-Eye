# All In Eye (AINE)

**Live architecture maps & in-map observability for distributed systems — in a single self-hosted binary.**

All In Eye (AINE) turns your running services, **Kafka/RabbitMQ** topics & queues, **Redis** caches, and **PostgreSQL/MySQL/MongoDB** tables into a clean, interactive system map — built with a **single Go 1.24 binary** and a **pure SVG React 19 UI** (**zero phone-home**, zero heavy graph libraries, zero vendor lock-in).

![All In Eye (AINE) interactive architecture & observability demo](./docs/assets/demo.gif)

---

## Why All In Eye?

Every growing engineering team hits the same wall:

- **Hand-drawn diagrams rot** the week after they're saved in Confluence or Miro.
- **APM & tracing tools drown you in span waterfalls** without ever showing how services, shared database tables, caches, and message brokers actually fit together.
- **Architecture reviews happen in the dark** — engineers propose changes without seeing blast radius, shared tables, or distributed cycles until they hit production.

**All In Eye bridges live production truth and collaborative architecture planning:**

1. **Zero-Friction Live Map (Read-Only):** Automatically discovers services, dependencies, and infrastructure sub-resources from OpenTelemetry/Grafana Beyla traffic, `docker-compose.yml`, Kubernetes YAML, and read-only pull scrapers — complete with edge **RED metrics** (`Avg/P95 Latency`, `RPS`, `Error Rate %`) and an in-map **Observability Hub**.
2. **Code-to-System Context:** Double-click any service to drill into its internal Clean Architecture modules and exact code-to-table/topic bindings via Iris `facts.json`.
3. **Safe `As-Is → To-Be` Planning:** Duplicate the read-only Live map into an isolated editable **Planning Board** to design future architecture, collect review comments, and run automated **PR Architecture Bot** diffs before merging.
4. **AI-Ready Topology (MCP):** Give AI coding assistants (Cursor, Claude Code, etc.) live architectural context and blast-radius analysis via the built-in stdio MCP server (`aine-mcp`).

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

- **Day-1 Onboarding in 3 Minutes:** Instead of digging through outdated wikis, new engineers open AINE, browse services grouped by Domain/Namespace, and step through interactive **User Flows** (`1 → 2 → 3 → 4`) to understand checkout, billing, or RAG pipelines end to end.
- **Incident Triage Without Context-Switching:** Spot rising `Error Rate %` and `P95 Latency` spikes directly on map edges, open the **Observability Hub** to inspect failing OTLP traces and logs, and highlight the failing path directly on the topology — with one-click deep-links to Grafana, Jaeger, and runbooks.
- **Safe Architecture Reviews (`As-Is → To-Be` & PR Bot):** Fork the Live map into an editable board to plan a Strangler Fig migration or new event flow (`Draft → In Review → Approved`), then wire **`aine-pr`** into GitHub Actions / GitLab CI to post automated architectural diffs and blast-radius warnings on every Pull Request.
- **Giving AI Coding Assistants Live System Context (`aine-mcp`):** Connect `aine-mcp` (stdio JSON-RPC) to your AI coding assistant so it can call `get_topology_summary`, `get_blast_radius`, `get_findings`, `get_service_architecture`, and `compare_releases` before suggesting refactors.

---

## Key Capabilities

- **Clean, Scalable System Map (20–120+ Services):** Infrastructure containers (`PostgreSQL`, `MySQL`, `MongoDB`, `Redis`, `Kafka`, `RabbitMQ`) rendered as grouped zones with logical sub-resources inside, obstacle-aware orthogonal routing, Domain / Kubernetes Namespace folding, Activity Time Windows (`15m / 24h / 7d / All`) with ghost detection, automatic LOD (`zoom < 0.45`), `ETag` + `gzip`, and **Technical Blueprint Dark / Crisp Daylight Light** themes.
- **Multi-Source Discovery & Built-in Privacy:**
  - **OpenTelemetry & Grafana Beyla (eBPF):** `OTLP/HTTP` (JSON & `application/x-protobuf` + `gzip`) on `:8080/v1/traces`, `/v1/logs`, `/v1/metrics`, plus optional `OTLP/gRPC` (h2c) on `:4317` through an in-memory Batch Aggregator with built-in **PII Scrubbing** (emails, phones, JWTs, API keys).
  - **Declarative & Pure-Go Pull Scrapers:** `docker-compose.yml`, Kubernetes YAML/API, and read-only pull scrapers (`Kafka`, `RabbitMQ`, `PostgreSQL`, `Docker`, `Kubernetes`) with zero external driver bloat.
- **Objective Architectural Findings (No Subjective Grades):** Toggleable cross-service findings backed by factual evidence — **Shared DB Tables**, **Orphan Topics/Queues**, **Distributed Cycles**, and **High Blast Radius** — alongside a lightweight **Service Catalog**.
- **Embeddable & Shareable Everywhere:** Safe iframe embed (`/?embed=1`), live server-side SVG (`GET /api/embed/svg`) for READMEs/Backstage/Confluence, read-only board share links with TTL, **`PNG (2x)` / `SVG` / `Mermaid`** exports, and Slack/MS Teams/Telegram drift & review webhooks.
- **Production-Hardened Out of the Box:** Non-root Docker image (`10001:10001`), CORS & embed allowlists, Security Headers, per-IP Rate Limiter, SHA-256 hashed DB API tokens, immutable Audit Log, `/healthz`, `/readyz`, `/metrics` (Prometheus), `log/slog` JSON logs, PostgreSQL HA Leader Election (`pg_try_advisory_lock`), versioned migrations, and Retention/TTL cleanup.

---

## Quick Start (3 Minutes)

### Option A: Interactive Docker Demo (Fastest)

```bash
docker compose -f docker-compose.demo.yml up --build
```

Open **`http://localhost:8080`** in your browser. The demo stack starts AINE alongside a live OTLP trace generator (`-generate-demo-otlp`) so you can immediately explore the Live map, Observability Hub, Service Drill-Down, User Flows, and Planning Boards.

### Option B: Explore 4 Realistic Showcase Workspaces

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

### Option C: Connect Your Own Services

Ready to point your own apps, Docker Compose stack, Kubernetes cluster, or brokers at AINE? Follow the step-by-step **[Connecting Services & Infrastructure Guide](./docs/CONNECTING_SERVICES.md)**.

### Option D: Local Browser Dropzone (0 Bytes Uploaded)

Want to visualize a `docker-compose.yml` or Kubernetes YAML manifest without ingesting anything into the server? Open AINE with **`?dropzone=1`** (or **`?mode=dropzone`**), select **`Sources ▾ → Local Browser Dropzone (0 bytes)`**, or click **`Local Dropzone (Private)`** on the empty onboarding screen.

- **100% client-side:** Drop or paste `.yml` / `.yaml` manifests (up to `2 MiB`) to parse them locally inside an isolated Web Worker — **0 bytes sent to any server** and zero backend API calls while in Dropzone mode.
- **Instant map & exports:** Explore the interactive architecture map, inspect local heuristic **Findings**, and export sanitized **`SVG`**, **`PNG (2×)`**, or **`Mermaid`** diagrams.
- **Admin kill switch:** Append `?dropzone=0` (or `?dropzone=false`, or set `window.__AINE_DROPZONE_DISABLED__ = true`) to disable Dropzone access. See **[Security, Privacy & HA Guide](./docs/SECURITY.md#client-side-browser-dropzone)** for full parser and export safeguards.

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

## Documentation Map

| Guide | What You'll Learn |
| :--- | :--- |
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
