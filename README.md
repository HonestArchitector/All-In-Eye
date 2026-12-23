# All In Eye (AINE)

**All In Eye (AINE)** is a lightweight, self-hosted, Docker-first interactive architecture & observability map for distributed systems (services, Kafka/RabbitMQ topics & queues, Redis caches, PostgreSQL/MySQL/MongoDB tables) — built with a single Go 1.24 binary and a pure SVG React 19 UI (**zero phone-home**, zero heavy graph libraries).

It combines **live runtime discovery**, **in-map observability context** (OTLP traces, logs, errors & RED metrics + deep-links to your existing stack), **isolated `As-Is → To-Be` & blank planning boards**, a **PR Architecture Bot**, **code-level drill-down** (via Iris `facts.json`), and an **MCP server** for AI coding assistants.

![All In Eye (AINE) interactive architecture & observability demo](./docs/assets/demo.gif)

---

## Screenshots

| Live Architecture (Dark) & Service Inspector | Observability Hub (OTLP Traces & Logs) |
| :---: | :---: |
| ![Live Architecture Dark](./docs/assets/live-dark.png) | ![Observability Hub](./docs/assets/observability-hub.png) |

| Code-Level Service Drill-Down (Iris `facts.json`) | Isolated Planning Board (`As-Is → To-Be`) |
| :---: | :---: |
| ![Service Drill-Down](./docs/assets/service-drilldown.png) | ![Board Editor](./docs/assets/board-editor.png) |

<details>
<summary>Crisp Daylight Light Theme (Live Traffic Flow)</summary>

![Live Architecture Light](./docs/assets/live-light.png)

</details>

---

## Key Features

- **Live System Map:** Infrastructure containers (`PostgreSQL`, `MySQL`, `MongoDB`, `Redis`, `Kafka`, `RabbitMQ`) rendered as clean zones with logical sub-resources inside, obstacle-aware orthogonal routing, anti-spaghetti folding, and **Technical Blueprint Dark / Crisp Daylight Light** themes.
- **Zero-Friction Discovery:**
  - **OpenTelemetry & Grafana Beyla (eBPF):** `OTLP/HTTP` (JSON & `application/x-protobuf` + `gzip`) on `:8080/v1/traces` and `OTLP/gRPC` (h2c) on `:4317`, buffered through an in-memory Batch Aggregator with built-in **PII Scrubbing** (emails, phones, JWTs, API keys).
  - **Declarative & Pull Sources:** `docker-compose.yml`, Kubernetes YAML/API, and pure-Go pull scrapers (`Kafka`, `RabbitMQ`, `PostgreSQL`, `Docker`, `Kubernetes`).
- **Live (Read-Only) vs. Editable Boards (`Fork to Board`):** Live topology is protected from accidental edits. Duplicate it into an isolated board to plan changes (`As-Is → To-Be`), track approval status (`Draft → In Review → Approved → Archived`), discuss via node/edge comments, restore version history, share read-only links with TTL, or export to **`PNG (2x)`**, **`SVG`**, and **`Mermaid`**.
- **Scale & Observability (20–120+ Services):** Domains / K8s Namespaces folding & drill-down, Activity Time Windows (`15m / 24h / 7d / All`) with ghost detection, automatic LOD (`zoom < 0.45`), `ETag` + `gzip`, edge **RED metrics** (`Avg/P95 Latency`, `RPS`, `Error Rate %`), lightweight **Service Catalog**, and toggleable objective **Findings** (shared DB tables, orphan resources, cycles, blast radius — no subjective "good/bad" verdicts).
- **User Flows & Embed:** Step-by-step scenario player (`1 → 2 → 3 → 4`) with Markdown/Mermaid export, safe iframe embed (`/?embed=1`), live server-side SVG (`GET /api/embed/svg`), and Slack/MS Teams/Telegram webhooks.
- **PR Architecture Bot (`cmd/aine-pr`) & AI MCP Server (`cmd/aine-mcp`):** Automated architectural diff + blast radius comments in GitHub/GitLab PRs, and live topology tools for AI assistants.
- **Production Hardening:** Non-root Docker image (`10001:10001`), CORS allowlist, Security Headers, per-IP Rate Limiter, SHA-256 hashed DB API tokens, immutable Audit Log, `/healthz`, `/readyz`, `/metrics` (Prometheus), `log/slog` JSON logs, PostgreSQL HA Leader Election (`pg_try_advisory_lock`), versioned migrations, and Retention/TTL.

---

## Quick Start (3 Minutes)

```bash
docker compose -f docker-compose.demo.yml up --build
```

Open `http://localhost:8080` to explore the interactive demo with a live OTLP trace generator.

### Local Development

```bash
# 1. Backend (Go 1.24+)
cd backend
go test ./...
go run ./cmd/aine -demo -addr :8080

# 2. Frontend (Node 22+)
cd web
npm install
npm test
npm run dev
```

To embed the production UI into the Go binary:
```bash
cd web && npm run build
cd ../backend && go build -o aine ./cmd/aine
```

---

## Documentation

- **User Guide & Deployment Plan (Docker → K8s):** [`docs/USER_AND_DEPLOY_GUIDE.md`](./docs/USER_AND_DEPLOY_GUIDE.md)
- **Security, Privacy & HA Guide:** [`docs/SECURITY.md`](./docs/SECURITY.md)
- **Kubernetes & Grafana Beyla Setup:** [`docs/KUBERNETES_BEYLA.md`](./docs/KUBERNETES_BEYLA.md)
- **Architecture & Layer Boundaries:** [`ARCHITECTURE.md`](./ARCHITECTURE.md)
- **Iris Code Facts Contract (`facts.json`):** [`docs/IRIS_SDK_CONTRACT.md`](./docs/IRIS_SDK_CONTRACT.md)
- **Roadmap:** [`docs/ROADMAP.md`](./docs/ROADMAP.md)
- **Changelog:** [`CHANGELOG.md`](./CHANGELOG.md)

---

## Licensing & Self-Hosted Enterprise

All In Eye (AINE) follows a dual-licensing Open-Core model:
- **OSS Core (`All-In-Eye`):** licensed under **GNU AGPL v3.0** (free for internal self-hosted use).
- **Self-Hosted Enterprise:** commercial license (no AGPL copyleft obligations) with native OIDC JWKS (`RS256`/`ES256`), SCIM 2.0, PostgreSQL Row-Level Security (RLS), Multi-Cluster Federation, Cloud Managed Scrapers (AWS/GCP/Azure), Remote HTTP/SSE MCP, offline Ed25519 licensing, Air-gapped bundle, Iris SDK integration, and SLA support.
