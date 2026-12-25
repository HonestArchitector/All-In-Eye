# Architecture of All In Eye (AINE)

All In Eye is engineered for **human maintainability and operational simplicity first**: a single self-contained Go binary with an embedded React/SVG web application, explicit package boundaries, zero hidden magic, and strict JSON contracts.

Whether you run it on a laptop in 3 minutes with embedded SQLite or deploy multiple replicas on Kubernetes backed by PostgreSQL, the internal architecture stays predictable, inspectable, and easy to reason about.

---

## 1. System Overview & Data Flow

All In Eye turns fragmented runtime signals (OpenTelemetry traces, eBPF spans, broker metadata, container manifests, and static code facts) into a single, deterministic architecture model.

```mermaid
flowchart TB
    subgraph Sources["Ingestion Sources"]
        OTLP["OTLP/HTTP (:8080/v1/traces, /v1/logs, /v1/metrics)<br/>& OTLP/gRPC h2c (:4317)"]
        Beyla["Grafana Beyla eBPF<br/>(Zero-Code Kernel Spans)"]
        Scrapers["Pull Scrapers (Leader-Elected)<br/>Kafka · RabbitMQ · PostgreSQL · Docker · K8s"]
        Manifests["Push Manifests<br/>docker-compose.yml · K8s YAML"]
        Iris["Iris CLI / SDK<br/>(facts.json Code Snapshots)"]
    end

    subgraph Core["Single Go Binary (cmd/aine)"]
        API["HTTP & gRPC API Layer<br/>(Auth/RBAC · Rate Limit · CORS · Security Headers)"]
        Norm["Normalizer & PII Scrubber<br/>(Routes, SQL Tables, Redis Keys, K8s DNS)"]
        Agg["In-Memory BatchAggregator<br/>(Default 3s Flush + Graceful SIGTERM Flush)"]
        Ring["In-Memory Telemetry RingBuffer<br/>(Recent Traces, Logs & Errors)"]
        Domain["Pure Domain Engine<br/>(Heuristics · Blast Radius · Topology Diff)"]
        Store["store.Repository Interface"]
    end

    subgraph Storage["Persistence Layer"]
        SQLite["Embedded SQLite<br/>(Zero-Dependency Single Node)"]
        Postgres["PostgreSQL<br/>(Multi-Replica HA + pg_try_advisory_lock)"]
    end

    subgraph Consumers["Consumers & Integrations"]
        WebUI["Embedded Web UI (embed.FS)<br/>Live Map · Boards · Drill-Down · Observability Hub"]
        Embed["Server-Side SVG Embed<br/>(/api/embed/svg & ?embed=1)"]
        MCP["AI Coding Assistants<br/>(aine-mcp Local Stdio Server)"]
        PRBot["CI/CD PR Architecture Bot<br/>(aine-pr CLI)"]
        Hooks["Outbound Webhooks<br/>(Slack · MS Teams · Telegram)"]
    end

    OTLP --> API
    Beyla --> API
    Manifests --> API
    Iris --> API
    Scrapers --> Norm

    API --> Norm
    Norm --> Agg
    API --> Ring
    Agg --> Store
    API --> Domain
    Domain --> Store

    Store --> SQLite
    Store --> Postgres

    API --> WebUI
    API --> Embed
    API --> Hooks
    Store -.-> MCP
    API -.-> MCP
    API -.-> PRBot
```

### How Data Moves Through the System

1. **Instant Bootstrap (30-second start):** Upload a `docker-compose.yml` (`POST /api/ingest/compose` or `-compose` flag) or Kubernetes manifests (`POST /api/ingest/k8s`) to immediately populate services, infrastructure containers (`PostgreSQL`, `MySQL`, `MongoDB`, `Redis`, `Kafka`, `RabbitMQ`), and dependency edges.
2. **Continuous Live Enrichment:** Application SDKs, an OpenTelemetry Collector, or Grafana Beyla send standard OTLP traces to `POST /v1/traces` (JSON or Protobuf + gzip) or `:4317` (gRPC h2c). `internal/ingest` extracts concrete resources (tables, topics, queues, cache prefixes), strips PII, collapses high-cardinality IDs, and buffers writes in `BatchAggregator` before flushing to the database.
3. **Pull-Based Infrastructure Discovery:** Optional background scrapers (`scrape.*` in `aine.yaml`) periodically query Kafka brokers, RabbitMQ Management API, PostgreSQL schemas, Docker, and Kubernetes APIs so even idle or uninstrumented resources appear on the map.
4. **Code-Level Drill-Down:** CI pipelines run static analysis and upload `facts.json` to `POST /api/services/{id}/snapshot`. Double-clicking any service opens its internal modules, layers, types, and resource-to-file bindings without cluttering the high-level system map.
5. **Non-Destructive Change Planning:** Engineers fork the read-only Live Architecture into an editable Board, propose new services or edge removals, collect team comments and approvals (`draft → in_review → approved → archived`), and export high-DPI **PNG (2x)**, **SVG**, or **Mermaid** diagrams for RFCs and ADRs.

---

## 2. Repository Layout & Strict Layer Boundaries

All In Eye enforces clean architectural boundaries so that changing a database engine, adding a new ingestion protocol, or evolving the UI layout never cascades across the codebase.

```text
contracts/
  topology.schema.json          # Single source of truth for Backend <-> Web UI topology payloads
  iris-facts.schema.json        # Platform-independent contract for service code drill-down
backend/
  cmd/aine/                     # Main HTTP + OTLP/gRPC server wiring, CLI flags, graceful shutdown
  cmd/aine-mcp/                 # Local stdio MCP server for AI coding assistants
  cmd/aine-pr/                  # PR Architecture Bot CLI (topology diff & blast radius reports)
  internal/domain/              # Pure domain models, heuristics, blast radius, topology diff
  internal/store/               # Repository interface + SQLite & PostgreSQL implementations
  internal/ingest/              # Independent ingestion adapters & PII/cardinality normalizer
  internal/telemetry/           # In-memory ring buffer for live traces, logs, and errors
  internal/auth/                # RBAC roles, hashed API tokens, HS256 JWT, trusted proxy SSO
  internal/config/              # aine.yaml parser with ${ENV_VAR} and *_file secret resolution
  internal/notify/              # Outbound webhook dispatcher (Slack, Teams, Telegram, generic)
  internal/mcp/                 # MCP JSON-RPC server & data sources (HTTP API or direct DB)
  internal/api/                 # Thin HTTP handlers, middleware, Prometheus metrics, embed.FS UI
web/
  src/api/                      # Typed HTTP client for backend endpoints
  src/domain/                   # Topology/board types, auto-folding, domain grouping, Mermaid export
  src/layout/                   # Deterministic container-grouped layout & orthogonal edge routing
  src/export/                   # Pure 2x PNG and vector SVG export directly from rendered canvas
  src/components/               # Focused React components (AtlasCanvas, TopBar, InspectorPanel, etc.)
```

### Dependency Rules

| Package / Layer | Allowed Dependencies | Forbidden Dependencies | Why This Boundary Matters |
| :--- | :--- | :--- | :--- |
| `backend/internal/domain` | Go standard library only | HTTP, SQL, YAML, third-party libs | Keeps core business logic (blast radius, heuristics, topology diff) 100% pure, deterministic, and fast to unit-test. |
| `backend/internal/ingest` | `internal/domain`, stdlib, protocol parsers | `internal/api`, direct SQL queries | Every ingestion source (Compose, K8s, OTLP, Beyla, scrapers) outputs a uniform `domain.IngestBatch`, making new sources trivial to add. |
| `backend/internal/store` | `internal/domain`, SQLite/Postgres drivers | HTTP handlers, ingestion parsers | Swapping between SQLite and PostgreSQL (or adding migrations) touches only `internal/store`. |
| `backend/internal/api` | `domain`, `store`, `ingest`, `auth`, `telemetry` | Raw SQL, OTLP wire parsing | Handlers stay thin: validate input, enforce RBAC & rate limits, delegate work, and write JSON/SVG responses. |
| `web/src/domain` & `web/src/layout` | Pure TypeScript only | React, DOM APIs, browser globals | Layout math, connector routing, anti-spaghetti folding, and Mermaid generation run in pure Node/Vitest without a browser. |

---

## 3. Frontend Rendering & Layout Pipeline

Unlike force-directed graph tools that bounce around unpredictably on every reload, All In Eye treats system architecture like an engineering blueprint: **stable coordinates, clean infrastructure containers, and orthogonal connectors**.

```mermaid
flowchart LR
    Topo["Topology JSON<br/>(/api/topology)"] --> Filter["Activity Window &<br/>Domain/Namespace Filter"]
    Filter --> Fold["Anti-Spaghetti Folding<br/>(Auto-fold private resources<br/>when container > 12 items)"]
    Fold --> Layout["Deterministic Layout Engine<br/>(web/src/layout/)<br/>Services + Container Zones"]
    Layout --> Route["Orthogonal Edge Router<br/>(connectors.ts)<br/>Ports · Channels · Labels"]
    Route --> SVG["Pure SVG Canvas<br/>(AtlasCanvas.tsx)<br/>Pan/Zoom · Focus · LOD"]
    SVG --> Export["Direct Export<br/>(canvasExport.ts)<br/>PNG 2x · Vector SVG · Mermaid"]
```

### Why Pure SVG Instead of WebGL or Heavy Graph Libraries?

- **Crisp typography at every zoom level:** Engineers spend most of their time reading service names, SQL table names, Kafka topics, and RED latency badges. Native SVG text stays razor-sharp on retina displays and inside exported documentation.
- **Deterministic, zero-jitter layout:** Force-directed physics engines rearrange the entire diagram whenever one node is added. A deterministic container-grouped layout preserves spatial memory so your team always knows where PostgreSQL, Kafka, and core services live.
- **Automatic Level-of-Detail (LOD) & Anti-Spaghetti Folding:** When a database or broker has more than 12 resources, private single-service resources are automatically folded while shared resources stay visible. Zooming out below `0.45` automatically switches to a lightweight LOD representation to keep large maps smooth.
- **First-class export:** Because the canvas is already clean vector SVG, exporting to **SVG** or **2x PNG** for RFCs, Confluence, or slide decks produces pixel-identical output without a headless browser.

---

## 4. Key Architectural Decisions

### Read-Only Live Map vs. Fork-to-Board Planning

In All In Eye, the **Live Architecture** view is strictly **read-only**. It represents observed reality from your telemetry and infrastructure scrapers. When an engineer wants to design a migration, remove a legacy Kafka topic, or introduce a new microservice, they click **Fork to Board** to create an isolated editable copy.

- **Why:** Mixing manual edits directly into live discovered topology leads to drift and confusion ("Is this service actually deployed, or did someone sketch it last month?"). Separating *observed state* from *proposed state* keeps the live map trustworthy while giving teams a full RFC workflow (`draft → in_review → approved → archived`), threaded comments, and automatic version history.

### Embedded SQLite by Default, PostgreSQL for Multi-Replica HA

- **Single-node simplicity:** Out of the box, AINE opens an embedded SQLite file (`./data/aine.db`) with automatic schema migrations. Zero external database setup is required to evaluate or run AINE for a small team.
- **Seamless HA upgrade:** Passing a `postgres://` or `postgresql://` DSN via `-db` / `AINE_DB` automatically switches to PostgreSQL. In multi-replica Kubernetes deployments (`replicaCount >= 2`), background pull scrapers and TTL retention jobs coordinate via `pg_try_advisory_lock` so **exactly one leader replica** runs scheduled background work while all replicas serve HTTP and OTLP traffic concurrently.

### In-Memory BatchAggregator & Telemetry RingBuffer

- **Decoupled OTLP ingestion:** Spikes in OpenTelemetry span volume can easily overwhelm synchronous database writes. `internal/ingest/aggregator.go` merges incoming batches in memory and flushes on a configurable interval (`otlp.flushInterval`, default `3s`) or when `otlp.maxPending` (default `500`) is reached — plus a guaranteed flush on `SIGTERM`/`SIGINT`.
- **Lightweight live observability:** Recent traces, logs, and error groups are stored in a bounded in-memory `telemetry.RingBuffer` per workspace (`internal/telemetry/buffer.go`). This powers the built-in Observability Hub without turning AINE into a heavy petabyte-scale time-series or log database.

> [!NOTE]
> All In Eye intentionally stores **architectural metadata only** (service names, normalized routes, table/topic names, and RED latency/error aggregates) — never raw SQL row payloads, HTTP request/response bodies, or message payloads. PII scrubbing runs in `internal/ingest/normalize.go` *before* anything is buffered or persisted.

---

## 5. OSS vs. Enterprise Build-Tag Isolation

All In Eye uses Go build tags (`//go:build !enterprise` vs. `//go:build enterprise`) to maintain a clean, auditable separation between the Open Source core and optional Self-Hosted Enterprise extensions.

```mermaid
flowchart LR
    Core["Core OSS Codebase<br/>(All-In-Eye-OSS)<br/>Live Map · OTLP/Beyla · Boards<br/>SQLite/Postgres · RBAC/Proxy SSO<br/>PR Bot · Local MCP · Helm"]

    subgraph OSSBuild["Default OSS Build (!enterprise)"]
        OSSStub["enterprise_oss.go<br/>GET /api/enterprise/license → edition: oss<br/>Enterprise routes → 501 Not Implemented"]
    end

    subgraph EntBuild["Self-Hosted Enterprise Build (enterprise)"]
        EntExt["Enterprise Extensions<br/>Native OIDC JWKS · SCIM 2.0<br/>PostgreSQL RLS · Cloud Scrapers<br/>Remote MCP (HTTP/SSE) · Offline Ed25519 License"]
    end

    Core --> OSSBuild
    Core -.->|"Optional build tag"| EntBuild
```

In the OSS binary:
- `GET /api/enterprise/license` explicitly returns `{"edition": "oss", "valid": false, "features": []}`.
- Enterprise-only endpoints (`/scim/v2/`, `GET /api/federation/compare`, `POST /api/ingest/cloud`, `POST /api/mcp`, `GET /api/mcp/sse`) return an explicit `501 Not Implemented` JSON error rather than silently failing or falling through to the SPA handler.
- Every core observability, mapping, planning, RBAC, PostgreSQL HA, PR Bot, and local `aine-mcp` capability works with **zero license requirements and zero phone-home**.

---

## 6. Related Documentation

- **[User & Deployment Guide](./docs/USER_AND_DEPLOY_GUIDE.md)** — End-to-end walkthrough from 3-minute Docker demo to single-node production and Kubernetes HA.
- **[Connecting Services](./docs/CONNECTING_SERVICES.md)** — Choose and configure OTLP SDKs, OTel Collector, Beyla, Docker Compose, or pull scrapers.
- **[Kubernetes & Grafana Beyla eBPF Guide](./docs/KUBERNETES_BEYLA.md)** — Zero-code kernel-level service discovery on Kubernetes.
- **[Iris SDK & Code Drill-Down Contract](./docs/IRIS_SDK_CONTRACT.md)** — Upload `facts.json` for service internals, release diffs, deep-links, and `aine-mcp`.
- **[Security, Privacy & HA Guide](./docs/SECURITY.md)** — Threat model, PII scrubbing, RBAC/SSO, rate limiting, audit logs, and production hardening.
