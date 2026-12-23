# Changelog

All notable changes to **All In Eye (AINE)** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-23

### What is All In Eye (AINE)?

**All In Eye (AINE)** is a lightweight, self-hosted, Docker-first interactive architecture & observability map for distributed systems — packaged as a single Go 1.24 binary with an embedded pure-SVG React 19 UI (**zero phone-home**, zero heavy graph libraries).

Instead of letting architecture diagrams rot in Miro or drowning in unreadable APM spiderwebs, AINE automatically builds a clean, container-grouped system map showing your services alongside concrete data resources (**PostgreSQL / MySQL / MongoDB tables**, **Kafka topics**, **RabbitMQ queues**, and normalized **Redis key prefixes**), overlays live observability context (OTLP traces, logs, errors & RED metrics), and lets teams safely plan changes on isolated **`As-Is → To-Be`** and blank boards.

### Quick Start (3 Minutes)

```bash
docker run -d --name aine -p 8080:8080 -p 4317:4317 -e AINE_DEMO=1 ghcr.io/honestarchitector/aine:1.0.0
```

Or run the full demo stack with a live OTLP trace generator:

```bash
docker compose -f docker-compose.demo.yml up --build
```

### Added

- **Live Architecture Map:**
  - Infrastructure containers (`PostgreSQL`, `MySQL`, `MongoDB`, `Redis`, `Kafka`, `RabbitMQ`) rendered as structured zones with logical sub-resources inside.
  - Obstacle-aware orthogonal edge routing, automatic anti-spaghetti folding for private resources, **Technical Blueprint Dark** & **Crisp Daylight Light** themes.
  - Scale features for 20–120+ services: Domain / Kubernetes Namespace folding & drill-down, Activity Time Windows (`15m / 24h / 7d / All`) with ghost service detection, automatic LOD (`zoom < 0.45`), Focus Mode, Blast Radius analysis, Service Catalog (`aine.dev/*` annotations), and toggleable objective **Findings** (shared DB tables, orphan resources, distributed cycles, high blast radius).
- **Zero-Friction Discovery & Ingestion:**
  - **OpenTelemetry & Grafana Beyla (eBPF):** `OTLP/HTTP` (JSON & `application/x-protobuf` + `gzip`) on `:8080/v1/traces`, `:8080/v1/logs`, `:8080/v1/metrics`, and `OTLP/gRPC` (h2c) on `:4317`, backed by an in-memory Batch Aggregator and built-in **PII Scrubber**.
  - **Declarative Sources:** `docker-compose.yml` (`POST /api/ingest/compose`, `-compose`) and Kubernetes YAML (`POST /api/ingest/k8s`).
  - **Read-Only Pull Scrapers:** pure-Go scrapers for `Kafka`, `RabbitMQ`, `PostgreSQL`, `Docker`, and `Kubernetes` API.
- **Observability Hub:**
  - Resizable telemetry drawer with live OTLP Traces (**Show on Map** path highlighting), Logs, Error Inbox, Edge RED metrics (`Avg/P95 Latency`, `RPS`, `Error Rate %`), and deep-links to external dashboards/runbooks.
- **Isolated Planning Boards (`Board Editor 2.0`):**
  - Read-only `Live Architecture` protected from accidental edits, with **Fork to Board** (`As-Is → To-Be`) and **Blank Board** modes, architecture templates, Undo/Redo, Auto-Layout, approval workflow (`draft → in_review → approved → archived`), node/edge comments, version history with restore, shareable read-only links with TTL, and one-click export to **`PNG (2x)`**, **`SVG`**, and **`Mermaid`**.
- **User Flows, Release Diff & Embed:**
  - Step-by-step **User Flows** player with Markdown/Mermaid export, **Release Diff** across topology snapshots, iframe embed (`/?embed=1`), live server-side SVG (`GET /api/embed/svg`), and Slack/MS Teams/Telegram webhooks.
- **Iris Code Drill-Down (`facts.json`):**
  - Service-level module/type architecture drill-down and resource-to-file bindings via `POST /api/services/{id}/snapshot` (`contracts/iris-facts.schema.json`).
- **Developer & AI Tooling:**
  - **PR Architecture Bot (`aine-pr`)** with GitHub Actions & GitLab CI templates for automated PR diff and blast radius comments.
  - **MCP Server (`aine-mcp`)** exposing live topology, blast radius, findings, service architecture, and diffs to AI coding assistants.
- **Production Hardening:**
  - Non-root multi-arch Docker image (`linux/amd64`, `linux/arm64`, UID `10001:10001`), SQLite & PostgreSQL storage backends with versioned migrations and HA Leader Election (`pg_try_advisory_lock`), CORS allowlist, Security Headers, per-IP Rate Limiter, SHA-256 hashed API tokens, immutable Audit Log, Retention/TTL, `/healthz`, `/readyz`, `/metrics` (Prometheus), and Helm Chart (`deploy/helm/aine/`).

### Release Artifacts

- Prebuilt cross-platform archives (`aine`, `aine-pr`, `aine-mcp`) for **Linux** (`amd64`, `arm64`), **macOS** (`amd64`, `arm64`), and **Windows** (`amd64`) + `SHA256SUMS.txt`.
- Multi-arch Docker image: `ghcr.io/honestarchitector/aine:1.0.0` (`latest`).
