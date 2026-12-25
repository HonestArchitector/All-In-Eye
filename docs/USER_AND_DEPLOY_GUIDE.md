# All In Eye — User & Deployment Guide

This guide takes you from your first live architecture map in **3 minutes** all the way to a **High-Availability Kubernetes** deployment.

- **Part 1: User Guide** — Navigating the live map, inspecting RED metrics & blast radius, planning architecture changes on Boards, exploring traces/logs, and integrating with AI assistants and CI/CD.
- **Part 2: Deployment Guide** — Progressive rollout from local Docker + SQLite to a team server with PostgreSQL + SSO and multi-replica Kubernetes with Helm.

---

# Part 1. User Guide

## 1. Quick Start (First Map in 3 Minutes)

You never have to draw boxes and arrows by hand. Pick the fastest entry point for your situation:

### Option A: Interactive Demo (Explore the UI Immediately)

Launch All In Eye with a pre-seeded Transactional Outbox / Inbox microservice architecture (`Service A`, `Service B`, `Redis`, `Kafka`, `PostgreSQL`) and a live OTLP trace generator:

```bash
docker compose -f docker-compose.demo.yml up --build
```

Open `http://localhost:8080` in your browser. Within seconds, live OTLP spans begin updating latencies, throughput, and the Observability Hub.

### Option B: Import an Existing `docker-compose.yml`

- **Via Web UI:** Click **Sources ▾ → Import docker-compose.yml** in the top bar.
- **Via CLI on startup:** Pass `-compose ./docker-compose.yml` (or `AINE_COMPOSE=./docker-compose.yml`).
- **Via API:** `curl -X POST http://localhost:8080/api/ingest/compose --data-binary @docker-compose.yml`

### Option C: Stream Live OpenTelemetry or Grafana Beyla Traffic

Point your instrumented services, OpenTelemetry Collector, or Grafana Beyla DaemonSet directly at All In Eye:

| Protocol | Endpoint | Content Types / Notes |
| :--- | :--- | :--- |
| **OTLP/HTTP** | `http://<aine-host>:8080/v1/traces` | `application/json` or `application/x-protobuf` (optional `gzip`) |
| **OTLP/gRPC (h2c)** | `<aine-host>:4317` | Enabled via `-grpc-addr :4317`, `AINE_GRPC_ADDR=:4317`, or `otlp.grpcAddr` |
| **OTLP Logs & Metrics** | `http://<aine-host>:8080/v1/logs` & `/v1/metrics` | Populates the built-in Observability Hub |

> [!TIP]
> Need step-by-step snippets for Go, Node.js, Python, Java, .NET, OTel Collector, or pull scrapers? See the dedicated **[Connecting Services Guide](./CONNECTING_SERVICES.md)**.

---

## 2. Navigating the Live Architecture Map

![All In Eye Live Architecture Map](./assets/live-dark.png)
*Live Architecture view showing services, infrastructure container zones (PostgreSQL, Kafka, Redis), orthogonal connectors, and the right-hand Inspector.*

- **Infrastructure Containers & Anti-Spaghetti Folding:** `PostgreSQL`, `MySQL`, `MongoDB`, `Redis`, `Kafka`, and `RabbitMQ` render as grouped color-coded zones containing concrete tables, topics, queues, and normalized cache key prefixes. When a container holds more than 12 resources, private single-service resources fold automatically while **shared resources** stay visible.
- **Pan, Zoom & Level-of-Detail (LOD):** Scroll to zoom around the cursor, drag the background to pan, and use **Fit-to-Screen** to recenter. Below `0.45` zoom, the canvas automatically switches to a lightweight LOD view so large topologies remain responsive.
- **Inspector Panel (click any node or edge):**
  - **Service Node:** Activity status (`Active` / `Idle` / `Stale`), `Domain / Namespace`, `Owner`, `Health`, `Latency`, `Throughput`, **Blast Radius** (upstream & downstream services affected by a change), **Connected Resources**, and **Service Catalog** (`Tier`, `On-Call`, description, plus links to `Repository`, `Runbook`, and `Dashboard`).
  - **Edge (Connection):** Protocol (`HTTP/REST`, `gRPC`, `PostgreSQL`, `Kafka`, `RESP / Redis`, etc.), direction, observed operations (normalized routes, SQL verbs, RPC methods), and **RED metrics** (`Avg / P95 Latency`, `RPS`, `Error Rate %`, `errorCount`).
- **Focus Mode:** Click **Focus** in the Inspector (or press `Esc` to exit) to isolate the immediate neighborhood around a single service or shared resource.
- **Domains & Activity Windows (`View ▾`):**
  - **Activity Window (`15m / 24h / 7d / All`):** Services with no traffic during the selected window fade into dashed "ghost" cards, making it easy to spot abandoned workloads.
  - **Domains / Namespaces:** Collapse an entire domain into a single summary block (`Fold`) or double-click it to drill inside.
- **Findings:** Toggle **Findings** in the top bar to overlay objective, evidence-backed architectural facts (never subjective scores): `shared_db_table`, `orphan_resource`, `distributed_cycle`, and `high_blast_radius`, each with a `confidence %` and concrete evidence.

![All In Eye Architectural Findings Overlay](./assets/findings-overlay.png)
*Findings & Overview drawer highlighting a Cross-Service Blast Radius finding across `Service A`, Kafka topic `Order 1`, and `Service B`.*

---

## 3. Built-In Observability Hub

Click the **Observability** drawer at the bottom of the screen to correlate topology edges with live runtime telemetry — without leaving the architecture map.

![All In Eye Observability Hub](./assets/observability-hub.png)
*Live Observability Hub correlating distributed traces, structured logs, and grouped errors with services on the map.*

- **Traces (`/api/telemetry/traces`):** Filter recent traces by service, status, or search query, and inspect span waterfalls (`/api/telemetry/traces/{traceId}`).
- **Logs (`/api/telemetry/logs`):** Stream OTLP logs filtered by `service`, `traceId`, `severity`, or text query.
- **Errors (`/api/telemetry/errors`):** Review grouped error signatures linked directly back to the affected service.

---

## 4. Planning Changes Safely (`Live` vs. `Editable Boards`)

In All In Eye, the **Live Architecture** map is always **read-only** so observed production reality can never be accidentally overwritten by a design sketch.

![All In Eye Editable Board](./assets/board-editor.png)
*Editable Board forked from Live Architecture with proposed nodes, planned edge removals, notes, and review workflow.*

1. **Fork to Board:** Click **Fork to Board** (or create a board from the workspace switcher in the top-left) to snapshot the current topology into an isolated planning canvas.
2. **Design Your Change:**
   - **Mark for Removal:** Select any existing edge and click `Mark for Removal` (or press `Del`) to render it as a red dashed line.
   - **Propose New Components:** Add planned services, tables, topics, queues, or caches along with green dashed proposed edges.
   - **Annotate:** Drop sticky notes and rearrange cards to communicate trade-offs clearly.
3. **Team Review & Version History:**
   - Move boards through an explicit approval lifecycle: **`draft → in_review → approved → archived`**.
   - Leave threaded comments anchored to specific services, edges, or the entire board and mark them **Resolved** as feedback is addressed.
   - Every save and status transition automatically records a snapshot in **Version History** so you can **Restore** any previous revision in one click.
4. **Share & Export for RFCs / ADRs:**
   - **Share Link:** Generate a read-only public link (`/?share=<token>`) with optional TTL (`ttlHours` or `expiresAt`) and instant revocation via `DELETE /api/drafts/{id}/share`.
   - **Export ▾:** Export crisp **PNG (2x)**, vector **SVG**, or **Mermaid** diagrams reflecting all board edits.

---

## 5. User Flows, Embeds, Code Drill-Down, MCP & PR Bot

- **User Flows (`View ▾ → User Flows`):** Step through end-to-end business scenarios (`1 → 2 → 3 → 4`) animated directly across the topology, and click **Export MD** to generate Markdown + Mermaid documentation.

![All In Eye User Flow Player](./assets/user-flow-player.png)
*Interactive User Flow Player stepping through `Order Checkout & Fulfillment` (Step 2/4) with live path highlighting and one-click Markdown export.*
- **Confluence / Notion / Backstage Embeds:**
  - **Interactive `iframe`:** Embed `https://<aine-host>/?embed=1` (optionally with `&share=<token>`). Add your wiki origin to `security.embedAllowedOrigins` in `aine.yaml` so the CSP `frame-ancestors` header permits framing.
  - **Live Server-Rendered SVG:** Embed `https://<aine-host>/api/embed/svg?theme=light&domain=orders` as a standard image tag (`<img>` or Markdown image) that stays up to date automatically.
- **Code-Level Service Drill-Down (`facts.json`):** Upload static architecture snapshots via `POST /api/services/{id}/snapshot` to unlock double-click inspection of internal layers, modules, types, and resource-to-file bindings. See **[Iris SDK & Code Drill-Down Contract](./IRIS_SDK_CONTRACT.md)**.
- **AI Coding Assistants (Local Stdio MCP):** Connect Cursor, Claude Desktop, or Windsurf using the `aine-mcp` binary (`aine-mcp -url http://localhost:8080` or `-db ./data/aine.db`) so AI agents can query `get_topology_summary`, `get_blast_radius`, `get_findings`, `get_service_architecture`, and `compare_releases`. *(Note: Remote HTTP/SSE MCP endpoints `/api/mcp` and `/api/mcp/sse` are available in Self-Hosted Enterprise.)*
- **PR Architecture Bot (`aine-pr`):** Automatically comment on Pull Requests / Merge Requests with architectural diffs and blast radius using the ready-to-use workflows in [`.github/workflows/aine-pr-bot.yml`](../.github/workflows/aine-pr-bot.yml) and [`deploy/ci/gitlab-aine-pr.yml`](../deploy/ci/gitlab-aine-pr.yml).

---

# Part 2. Progressive Deployment Guide

Start simple and move to the next tier only when your team size, traffic volume, or HA requirements call for it.

```mermaid
flowchart LR
    L1["Tier 1: Local Laptop<br/>Docker + Embedded SQLite<br/>(3-Minute Setup)"] --> L2["Tier 2: Team Server<br/>Docker + PostgreSQL<br/>+ Proxy SSO & Scrapers"]
    L2 --> L3["Tier 3: Production K8s<br/>Helm Chart + 2+ Replicas<br/>+ Postgres HA + Beyla eBPF"]
    L3 -.->|"Optional Enterprise"| L4["Tier 4: Air-Gapped Enterprise<br/>Native OIDC · SCIM 2.0<br/>RLS · Offline Ed25519 License"]
```

## Tier 1. Local Laptop / Single-Developer Evaluation

- **Storage:** Embedded SQLite (`/data/aine.db`) — zero external dependencies.
- **Run with Docker:**
  ```bash
  docker run -d --name aine \
    -p 8080:8080 -p 4317:4317 \
    -e AINE_DEMO=1 \
    -e AINE_GRPC_ADDR=:4317 \
    -v aine_data:/data \
    ghcr.io/honestarchitector/aine:1.0.0
  ```
- **Best for:** Evaluating All In Eye, analyzing a local Docker Compose project, or preparing architecture diagrams for an RFC.

---

## Tier 2. Team Server (1–3 Teams, 5–30 Services)

Move to PostgreSQL and enable authentication + pull scrapers via `aine.yaml`.

1. **Create a PostgreSQL database** and pass the DSN via `AINE_DB`:
   ```bash
   export AINE_DB="postgres://aine:${PG_PASSWORD}@pg-host:5432/aine?sslmode=require"
   ```
   All In Eye detects `postgres://` / `postgresql://` automatically and runs idempotent schema migrations (`schema_migrations`) on startup.
2. **Create `aine.yaml`** (start from [`aine.example.yaml`](../aine.example.yaml)):
   - Enable `auth.enabled: true` and configure either **Reverse-Proxy SSO** (`trustedProxyHeaders: true` **plus** `trustedProxyCidrs` for Nginx, Traefik, `oauth2-proxy`, Keycloak, Pomerium, Authelia, or Cloudflare Access) or **HS256 JWT** (`auth.jwtSecret` / `security.jwtSecretFile`).
   - Lock down `security.corsAllowedOrigins`, `security.rateLimitRps`, and `retention.nodeTtl: "168h"`.
   - Enable infrastructure pull scrapers (`scrape.kafka`, `scrape.postgres`, `scrape.rabbitmq`, `scrape.docker`) and webhooks (`notifications.webhooks`).
3. **Mint Scoped API Tokens** for CI/CD pipelines and OTLP collectors via `POST /api/tokens` (stored as SHA-256 hashes with optional `ttlHours`).
4. **Enable PR Architecture Bot** using [`.github/workflows/aine-pr-bot.yml`](../.github/workflows/aine-pr-bot.yml) or [`deploy/ci/gitlab-aine-pr.yml`](../deploy/ci/gitlab-aine-pr.yml).

---

## Tier 3. Production Kubernetes (HA, 20–120+ Services)

Deploy multiple stateless replicas behind a Kubernetes Service using the official Helm chart in [`deploy/helm/aine/`](../deploy/helm/aine/) (or raw manifests in [`deploy/k8s/aine-deployment.yaml`](../deploy/k8s/aine-deployment.yaml)).

### Step 1: Create the Database Secret

```bash
kubectl create namespace observability
kubectl -n observability create secret generic aine-secrets \
  --from-literal=postgres-dsn='postgres://aine:STRONG_PASSWORD@postgres.observability.svc:5432/aine?sslmode=require'
```

### Step 2: Install the Helm Chart

```bash
helm upgrade --install aine deploy/helm/aine \
  --namespace observability \
  --set replicaCount=2 \
  --set env.logFormat=json \
  --set env.logLevel=info
```

### Step 3: Enable Zero-Code eBPF Discovery (Recommended)

Deploy Grafana Beyla so cluster-wide HTTP, gRPC, database, and broker traffic populates All In Eye without modifying application code. See the full walkthrough in **[Kubernetes & Grafana Beyla eBPF Guide](./KUBERNETES_BEYLA.md)**.

### How High Availability Works

- **Leader Election (`pg_try_advisory_lock`):** When `replicaCount >= 2`, all replicas serve HTTP and OTLP traffic simultaneously, while pull scrapers and TTL retention cleanup coordinate through PostgreSQL advisory locks so **exactly one leader replica** executes scheduled background jobs.
- **Disruption Safety:** The Helm chart provisions a `PodDisruptionBudget` (`minAvailable: 1`) and non-root security contexts (`runAsUser: 10001`, `readOnlyRootFilesystem: true`, `capabilities.drop: ["ALL"]`).
- **Observability:** Pod annotations (`prometheus.io/scrape: "true"`, `prometheus.io/port: "8080"`, `prometheus.io/path: "/metrics"`) are pre-configured out of the box.

> [!NOTE]
> **Tier 4 — Air-Gapped Self-Hosted Enterprise:** Organizations operating in fully isolated networks with strict compliance requirements can deploy the optional **Self-Hosted Enterprise** edition, which adds native OIDC (`RS256`/`ES256` with offline `jwksFile`), SCIM 2.0 provisioning, PostgreSQL Row-Level Security (RLS), cloud scrapers, remote HTTP/SSE MCP, and offline Ed25519 licensing (**zero phone-home**).

---

## Configuration Reference

### CLI Flags & Environment Variables (`cmd/aine`)

| CLI Flag | Environment Variable | Default | Description |
| :--- | :--- | :--- | :--- |
| `-addr` | `AINE_ADDR` | `:8080` | HTTP listen address (Web UI, REST API, OTLP/HTTP, `/metrics`). |
| `-grpc-addr` | `AINE_GRPC_ADDR` | `""` | Optional OTLP/gRPC (h2c) listen address (e.g., `:4317`). Overrides `otlp.grpcAddr`. |
| `-db` | `AINE_DB` | `./data/aine.db` | SQLite file path or PostgreSQL DSN (`postgres://...` / `postgresql://...`). |
| `-config` | `AINE_CONFIG` | `""` | Path to `aine.yaml` (supports `${ENV_VAR}` expansion and `*_file` secret mounts). |
| `-compose` | `AINE_COMPOSE` | `""` | Optional `docker-compose.yml` to ingest once on startup. |
| `-demo` | `AINE_DEMO` | `false` (`1`/`true`) | Seed demo topology & telemetry if the database is empty. |
| `-generate-demo-otlp` | `AINE_GENERATE_DEMO_OTLP` | `""` | Run binary as a demo OTLP/HTTP trace generator targeting the given `/v1/traces` URL. |
| `-generate-interval` | — | `5s` | Interval between demo OTLP batches when `-generate-demo-otlp` is set. |
| — | `AINE_LOG_FORMAT` | `text` | Log format: `text` or `json` (recommended in Kubernetes). |
| — | `AINE_LOG_LEVEL` | `info` | Log verbosity: `debug`, `info`, `warn`, or `error`. |

### `aine.yaml` Top-Level Sections

| Section | Key Fields | Purpose |
| :--- | :--- | :--- |
| `auth` | `enabled`, `jwtSecret`, `trustedProxyHeaders`, `trustedProxyCidrs`, `defaultRole`, `adminGroups`, `editorGroups`, `tokens` | RBAC (`viewer`, `editor`, `admin`), proxy SSO, HS256 JWT, static or hashed API tokens. |
| `security` | `corsAllowedOrigins`, `embedAllowedOrigins`, `rateLimitRps`, `rateLimitBurst`, `otlpRateLimitRps`, `otlpRateLimitBurst`, `jwtSecretFile` | Strict CORS allowlist, iframe framing allowlist, per-IP token-bucket rate limits, secret file mounts. |
| `retention` | `nodeTtl`, `snapshotTtl`, `auditTtl`, `cleanupPeriod` | Automatic TTL cleanup of stale nodes, snapshots, and audit logs (default `cleanupPeriod: 1h`). |
| `otlp` | `grpcAddr`, `flushInterval`, `maxPending` | OTLP/gRPC port and `BatchAggregator` tuning (defaults: `flushInterval: 3s`, `maxPending: 500`). |
| `notifications` | `webhooks` | Outbound Slack, MS Teams, Telegram, or generic JSON webhooks for drift and board events. |
| `scrape` | `interval`, `kafka`, `rabbitmq`, `postgres`, `docker`, `kubernetes` | Leader-elected pull scrapers (default `interval: 60s`, minimum `5s`). |

---

## Verification Checklist

After starting All In Eye, verify health, database readiness, and ingestion metrics:

```bash
# 1. Liveness probe (always 200 OK while process is alive)
curl -sf http://localhost:8080/healthz

# 2. Readiness probe (pings SQLite/PostgreSQL and reports schema version)
curl -sf http://localhost:8080/readyz

# 3. Prometheus metrics (confirm OTLP batches and discovered services/edges)
curl -sf http://localhost:8080/metrics | grep -E "atlas_(otlp|topology|rate_limited|http_errors)"
```

**What you should see:**
- `/healthz` returns `{"schemaVersion":"...","status":"ok"}`.
- `/readyz` returns `{"dbSchemaVersion":...,"schemaVersion":"...","status":"ready"}`.
- `/metrics` exposes `atlas_uptime_seconds`, `atlas_http_requests_total`, `atlas_http_errors_total`, `atlas_rate_limited_total`, `atlas_otlp_batches_total`, `atlas_otlp_errors_total`, `atlas_audit_events_total`, `atlas_topology_services`, and `atlas_topology_edges`.

---

## Troubleshooting

| Symptom | Likely Cause | How to Fix |
| :--- | :--- | :--- |
| Pod fails `readinessProbe` (`/readyz` returns `503`) | Database unreachable or invalid `AINE_DB` DSN. | Check pod logs (`AINE_LOG_LEVEL=debug`), verify the `aine-secrets` PostgreSQL DSN, and confirm network policies allow port `5432`. |
| `401 Unauthorized` behind Nginx / Traefik / `oauth2-proxy` | Reverse proxy IP is not trusted for `X-Auth-*` headers. | Add your ingress/proxy subnet to `auth.trustedProxyCidrs` in `aine.yaml` (e.g., `["10.0.0.0/8", "127.0.0.1/32"]`). |
| `429 Too Many Requests` from OTel Collector or Beyla | High-volume trace bursts hit the per-IP rate limiter. | Increase `security.otlpRateLimitRps` and `security.otlpRateLimitBurst` in `aine.yaml` (separate from the general UI/API limit). |
| Map stays empty after sending OTLP traces | Missing `service.name` or decoding error on `/v1/traces`. | Check `atlas_otlp_batches_total` and `atlas_otlp_errors_total` on `/metrics`. Enable `AINE_LOG_LEVEL=debug` and confirm spans include `service.name` (or `k8s.deployment.name` for Beyla). |
| Embedded `iframe` is blocked in Confluence / Notion | Default CSP sets `frame-ancestors 'none'` and `X-Frame-Options: DENY`. | Add your wiki domain to `security.embedAllowedOrigins` in `aine.yaml` and load the URL with `?embed=1`. |

---

## Next Steps

- **[Connecting Services](./CONNECTING_SERVICES.md)** — Connect OTLP SDKs, OTel Collector, Docker Compose, or pull scrapers.
- **[Kubernetes & Grafana Beyla eBPF Guide](./KUBERNETES_BEYLA.md)** — Zero-code cluster-wide discovery on Kubernetes.
- **[Iris SDK & Code Drill-Down Contract](./IRIS_SDK_CONTRACT.md)** — Add code-level module drill-down and MCP AI integration.
- **[Security, Privacy & HA Guide](./SECURITY.md)** — Harden RBAC, PII scrubbing, rate limits, and audit logging.
- **[Architecture Overview](../ARCHITECTURE.md)** — Deep dive into internal layers and design decisions.
