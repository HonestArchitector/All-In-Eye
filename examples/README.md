# All In Eye (AINE) — Showcase & Test Projects

Four distinct, realistic project templates designed both for **end-to-end verification** and for **public visual demonstrations** (GIFs, screenshots, talks, blog posts, and live workshops).

Together, these 4 projects cover **100% of AINE's capabilities**.

## Feature Coverage Matrix

| # | Project Template | Workspace ID | Stack & Infrastructure | Core AINE Features Demonstrated |
|---|---|---|---|---|
| **01** | [01-ecommerce-outbox](01-ecommerce-outbox/README.md) | `ecommerce-outbox` | Go, C#, TS, Python · **Kafka**, **PostgreSQL** (Outbox/Inbox), **Redis** | Docker Compose ingest, OTLP Traces/Logs/Metrics, **Show on Map**, **Error Inbox**, **PII Scrubber**, **Iris Drill-Down**, **User Flow**, **Release Diff** (`v1 -> v2`) |
| **02** | [02-fintech-k8s-cloud](02-fintech-k8s-cloud/README.md) | `fintech-k8s` | Go, Java, Python · **Kubernetes**, **AWS RDS / MSK / SQS**, **Redis** | **Kubernetes YAML ingest**, **Cloud Inventory ingest**, **Domains / LOD**, **Service Catalog** (Tier/Owner/Grafana/Runbook/Repo), **Blast Radius**, SEV-1 Incident Triage, Production `aine.yaml` |
| **03** | [03-monolith-to-microservices](03-monolith-to-microservices/README.md) | `monolith-migration` | Java Monolith -> Go/Node · **PostgreSQL**, **Redis**, **Kafka** | **Board Editor 2.0**: isolated **Fork Board** (`As-Is -> To-Be`) + **Blank Board** (Greenfield RFC), Collaboration (`in_review`, comments), **Iris Cycles Drill-Down**, **PR Architecture Bot (`aine-pr`)** |
| **04** | [04-ai-data-streaming](04-ai-data-streaming/README.md) | `ai-streaming` | Go, Python, Rust, TS · **RabbitMQ**, **MongoDB**, **PostgreSQL (pgvector)**, **Redis** | Multi-broker/NoSQL containers, **LLM Latency & 429 Error** Observability, **User Flow** (RAG), **Live Embed SVG** (`embed-demo.html`), **MCP** (`aine-mcp` & Remote SSE) |

## Quick Start (Load All 4 Projects at Once)

1. Start All In Eye (AINE):
```powershell
cd backend
go run ./cmd/aine -addr :8080
```

2. In a second terminal, load all 4 projects into 4 separate workspaces:
```powershell
# Windows (PowerShell)
.\examples\load-examples.ps1

# macOS / Linux (Bash)
./examples/load-examples.sh
```

3. Open `http://localhost:8080` and switch between workspaces in the top bar:
   - `ecommerce-outbox`
   - `fintech-k8s`
   - `monolith-migration`
   - `ai-streaming`

### Load a Single Project
```powershell
.\examples\load-examples.ps1 -Project ecommerce
.\examples\load-examples.ps1 -Project fintech
.\examples\load-examples.ps1 -Project monolith
.\examples\load-examples.ps1 -Project ai
```

## Recommended Demo Script (for Videos, GIFs & Articles)
1. **Hook (10s):** Open `ecommerce-outbox` -> show live polyglot map -> click **Observability Hub** -> pick failing `504` trace -> click **Show on Map** to highlight the exact broken path.
2. **Code Context (10s):** Double-click `order-service` -> drill down into Clean Architecture modules & `Transaction Outbox` binding.
3. **Architecture Planning (10s):** Switch to `monolith-migration` -> open `Strangler Fig Phase 1` board -> show how teams plan `As-Is -> To-Be` safely without touching Live.
4. **Scale & Docs (10s):** Switch to `fintech-k8s` to show **Domains & Blast Radius**, then open `examples/04-ai-data-streaming/embed-demo.html` to show a **Live Embed SVG**.
