# All In Eye — Roadmap & Architectural Decisions

This roadmap tracks the released capabilities of **All In Eye (`All-In-Eye-OSS`)**, active security and reliability hardening for `v1.0.1`, the community-driven backlog beyond `v1.0`, and the factual boundary between **OSS Core (`AGPL v3.0`)** and the optional **Self-Hosted Enterprise** edition.

---

## Product Vision

**All In Eye** is a self-hosted, Docker-first tool for interactive **Code-to-Runtime Architecture Maps**:

- **Resource-Container Topology:** Infrastructure containers (`Redis`, `Kafka`, `RabbitMQ`, `PostgreSQL`, `MySQL`, `MongoDB`) render as grouped regions with logical sub-resources inside (key prefixes, topics, queues, tables) and directed service-to-resource data flows.
- **No Arbitrary Score Dashboards:** Focuses on interactive architecture planning (**Draft Mode: `As-Is → To-Be`**), one-click export (`PNG 2x`, `SVG`, `Mermaid`) for RFCs/ADRs/docs, and module-level drill-down from optional static-analysis snapshots (`facts.json`).
- **Evidence-First Heuristics:** Surfaces observable facts, topology relationships, and explainable heuristics with confidence values — never black-box verdicts or rigid pass/fail scores.

---

## Core Architectural Decisions

1. **Progressive Enrichment (Zero Empty Screen):**
   - **Instant start:** Load demo data (`AINE_DEMO=1`), open the read-only playground (`-playground`), use the zero-upload **Browser Dropzone** (`?dropzone=1`), or import `docker-compose.yml` / Kubernetes YAML.
   - **Live runtime topology:** Ingest OpenTelemetry (`OTLP/HTTP` JSON/Protobuf and `OTLP/gRPC`) and Grafana Beyla eBPF spans with automatic cardinality normalization (`a-service-cache:12345` → `a-service-cache:*`, `/orders/42` → `/orders/:id`).
   - **Optional code-level internals:** Push `facts.json` snapshots (`POST /api/services/{id}/snapshot`) for module/type drill-down and file-level resource bindings.
2. **Anti-Spaghetti Folding at Scale:** When a container holds more than `12` sub-resources, shared resources (used by 2+ services) stay visible while private resources collapse into expandable per-service chips (`Service A (+14)`). Domains/namespaces and zoom-based LOD keep `20–120` service maps readable.
3. **Long-Term Maintainability:**
   - **Backend:** Go `1.24+`, clean layering (`domain` → `store` → `ingest` → `api`), SQLite (`modernc.org/sqlite`) and PostgreSQL behind `store.Repository`, single static binary (`CGO_ENABLED=0`) embedding the frontend via `embed.FS`.
   - **Frontend:** TypeScript + React 19 + Vite + pure SVG without heavy graph frameworks; pure domain/layout functions tested with `node --test`.
   - **Shared Schema:** `contracts/topology.schema.json` (`1.0.0`) and `contracts/iris-facts.schema.json`.

---

## Release Timeline

```mermaid
flowchart LR
    V100["v1.0.0 (Released)<br/>Core Map · Scrapers · Diff · MCP<br/>PG HA · K8s/Beyla · PR Bot · Flows<br/>Local Auth · + Connect · Dropzone"] --> V101["v1.0.1 (In Progress)<br/>Security & Reliability Hardening<br/>Helm Secrets · gRPC TLS/Fail-Closed<br/>netguard Split · PBKDF2 SecretBox"]
    V101 --> Next["Post-v1.0 Backlog<br/>Read-Only Git Scanner Worker<br/>500+ Service Scale & Virtualization<br/>Continuous Drift Monitoring"]
```

---

## `v1.0.0` — Released

All core milestones through `v1.0.0` are shipped and verified in `All-In-Eye-OSS`:

| Area | Shipped Capabilities |
| :--- | :--- |
| **Interactive Live Map** | Resource-container SVG canvas (`AtlasCanvas`), pan/zoom, drag-and-drop coordinate persistence, search, Light/Dark themes, anti-spaghetti resource folding, subsystem focus mode (`Focus on Subsystem` / `Focus on Resource`), **Draft Mode** (`As-Is → To-Be` editing & notes), and 1-click export (`PNG 2x`, `SVG`, `Mermaid`). |
| **Code-Level Drill-Down** | `ServiceDrilldown` SVG renderer (`Modules` / `Modules + Types`), incoming/outgoing dependency highlighting, `facts.json` snapshot ingestion (`contracts/iris-facts.schema.json`), and deep-links (`?service=...&view=architecture&module=...&focus=...`). |
| **Pull Scrapers & Heuristics** | `aine.yaml` configuration and read-only pull scrapers for **Kafka**, **RabbitMQ**, **PostgreSQL** (`information_schema`, TLS 1.2+ & verified `SCRAM-SHA-256`), **Docker**, and **Kubernetes**, plus explainable heuristics (`Shared Database Table`, `Orphan Topic / Dead Queue`, `Distributed Cycle`, `Cross-Service Blast Radius`) and file-level resource bindings. |
| **Release Diff & MCP** | Release snapshot storage (`topology_snapshots`), visual topology diff (`GET /api/diff`), and stdio **AINE MCP Server** (`aine-mcp`, `-db` and `-url` modes) with 5 tools: `get_topology_summary`, `get_blast_radius`, `get_findings`, `get_service_architecture`, and `compare_releases`. |
| **OTLP Scale & Hardening** | `OTLP/HTTP` (JSON, Protobuf, gzip) and `OTLP/gRPC` (`:4317`), bounded `BatchAggregator`, `telemetry.storeRawLogs: false` default, best-effort `ScrubPII`, YAML bomb AST guard (`2 MiB`), strict CSP/CORS/HSTS, per-IP API & OTLP rate limiting, `/healthz`, `/readyz`, `/metrics`, structured `log/slog` with DSN redaction, versioned migrations, and TTL retention. |
| **Multi-Workspace, Auth & HA** | PostgreSQL `store.Repository`, `pg_try_advisory_lock` leader election, workspaces (`X-Atlas-Workspace`), RBAC (`viewer` / `editor` / `admin`), hashed `nat_...` API tokens, HS256 JWT, trusted reverse-proxy SSO, optional **Local Auth** (`PBKDF2-HMAC-SHA256`, `HttpOnly` sessions, CSRF, invites), hashed read-only share links, and append-only `audit_events`. |
| **Scale, PR Bot & Catalog** | **`aine-pr`** CLI & GitHub Action / GitLab CI templates for architecture PR diffs, domain & Kubernetes namespace grouping/collapsing (`domain:<name>`), basic zoom LOD, `ETag` + gzip, time windows (`15m` / `24h` / `7d` / `All`), edge RED metrics, `CODEOWNERS` / Backstage `catalog-info.yaml` / `aine.dev/*` catalog metadata. |
| **Collaboration, Flows & Embed** | **User Flows** (`FlowPlayerBar` + Markdown/Mermaid export), board comments & pins, approval statuses (`Draft → In Review → Approved → Archived`), version history & restore, optimistic concurrency (`revision`), single-node presence/advisory locks, iframe embed (`/?embed=1`), live SVG (`GET /api/embed/svg`), webhooks (Slack, MS Teams, Telegram, Generic), and opt-in **Weekly Drift Digest** & Change Feed. |
| **Kubernetes & eBPF** | Raw K8s manifests, Helm chart (`deploy/helm/aine/`), non-root hardened container (`10001:10001`), and **Grafana Beyla** eBPF auto-discovery guide (`deploy/k8s/beyla-daemonset.yaml`, [`KUBERNETES_BEYLA.md`](./KUBERNETES_BEYLA.md)). |
| **Private Intake & Showcases** | Zero-upload **Browser Dropzone** (Web Worker parsing with `2s` timeout), read-only `-playground` mode, static export (`-export-static-playground` for GitHub Pages / CDN), and admin-only **`+ Connect`** manual infrastructure targets encrypted at rest via `SecretBox` (`AES-256-GCM`). |

---

## `v1.0.1` — In Progress (Security & Reliability Hardening)

`v1.0.1` focuses purely on tightening defaults, transport security, SSRF isolation, and operational reliability across OSS deployments without breaking existing workflows:

- **Helm Secure-by-Default Posture:** Defaults to `auth.enabled: true`, stores `aine.yaml` in a Kubernetes `Secret` (with an `existingSecret` option), and emits loud startup warnings on non-loopback unauthenticated binds.
- **OTLP/gRPC Fail-Closed & TLS 1.2+:** `otlp_grpc` fails closed when `authFn == nil` and supports optional TLS (`MinVersion: tls.VersionTLS12`) alongside `h2c` for local and service-mesh setups.
- **PostgreSQL Scraper Downgrade Protection:** Rejects `CleartextPassword` (`authType == 3`) over non-TLS connections unless `sslMode: disable` is explicitly configured, and warns on `prefer` plaintext downgrades and unverified TLS modes.
- **Stricter `netguard` Coverage & Policy Split:** Splits `AllowLoopback` and `AllowCGNAT` from `AllowPrivateNetworks` while keeping cloud metadata and link-local ranges unconditionally blocked; routes config-loaded scrapers (Docker/Kafka/Postgres/RabbitMQ) and `mcp.HTTPSource` (`16 MiB` cap) through `netguard` with `io.LimitReader` response caps.
- **Crypto & Secret Hardening:** `SecretBox` derives passphrase keys via `PBKDF2-HMAC-SHA256` (`100,000` iterations, domain salt) while keeping 32-byte hex/base64 keys direct; `generateRandomHex` fails closed without timestamp fallback; `JWTSecret` enforces `>= 32` bytes.
- **SVG & Embed Isolation:** `/api/embed/svg` serves `default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:` with bounded canvas width, and `svgSanitize.ts` validates `fill`, `stroke`, `filter`, `clip-path`, `mask`, and `marker-*` `url(...)` references.
- **Bounded Graph Analysis, Queues & Scraping:** Enforces `50,000` visits / `200` findings / `usedEdges` edge deduplication in **both** backend (`heuristics.go`) and client (`clientHeuristics.ts`) cycle DFS; adds a bounded concurrency queue to `webhook.DispatchAsync`; and hardens `ScrapeManager` with overlap prevention, per-scraper timeout across `ApplyBatch`, and URL userinfo redaction in `LastError`.
- **PII Scrubber Clarity:** Keeps `ScrubPII` explicitly documented as best-effort defense-in-depth (not a certified DLP engine), covering `token=`, `authorization:`, `cookie:` / `set-cookie:`, and URL userinfo redaction.

---

## Post-`v1.0` Backlog (Community-Driven)

These items are candidate enhancements prioritized based on user feedback rather than fixed dates:

- [ ] **Read-only Git scanner worker:** Optional background cloning via read-only tokens to generate static-analysis snapshots without modifying existing CI pipelines.
- [ ] **Large-fleet scale (`120 → 500+` services):** Automatic domain clustering and viewport render virtualization on the pure SVG canvas.
- [ ] **Continuous scheduled drift alerts:** Periodic comparison between live runtime topology and a pinned baseline snapshot with automated webhook notifications.

---

## Open-Core Boundary

All In Eye uses a dual-licensing model: **GNU AGPL v3.0** for `All-In-Eye-OSS` and an optional **Commercial Self-Hosted Enterprise** edition (offline Ed25519 license verification, zero phone-home). See [`LICENSING_FAQ.md`](./LICENSING_FAQ.md) for licensing scenarios.

| Capability Area | OSS Core (`AGPL v3.0`) | Self-Hosted Enterprise |
| :--- | :--- | :--- |
| **Discovery & Ingest** | Docker Compose, Kubernetes (single cluster), OTLP (JSON/Protobuf/gRPC), Grafana Beyla, Kafka/RabbitMQ/PostgreSQL/Docker/Redis scrapers, Browser Dropzone | Multi-cluster & multi-environment federation, cloud managed scrapers (AWS / GCP / Azure) |
| **Visualization & Collaboration** | Resource-container map, domains/namespaces, time windows, Draft Mode (`As-Is → To-Be`), exports, Release Diff, `facts.json` drill-down, Service Catalog, User Flows, board comments/versions/presence, embed, drift digest & webhooks | Enterprise governance policies & SLA support |
| **CI & AI Integration** | Local stdio MCP server (`aine-mcp`), REST API, PR diff CLI (`aine-pr`) | Remote HTTP/SSE MCP server with RBAC |
| **Security & Operations** | Open mode, Local Auth, hashed API tokens, HS256 JWT, trusted proxy SSO, `netguard` SSRF defense, `ScrubPII`, `audit_events`, `/metrics`, SQLite/PostgreSQL, HA leader election, Helm chart | Native OIDC/OAuth2 (`RS256`/`ES256` JWKS), SCIM 2.0 provisioning, PostgreSQL Row-Level Security (`SET LOCAL app.workspace_id`), SSO-only/MFA policies, SIEM audit export, air-gapped bundle |

---

## Related Documentation

- **[Security, Privacy & HA Guide](./SECURITY.md)** — Full control matrix, `aine.yaml` hardening, and HA configuration.
- **[InfoSec & Procurement Brief](./INFOSEC_BRIEF.md)** — Executive summary for security and compliance reviews.
- **[User & Deployment Guide](./USER_AND_DEPLOY_GUIDE.md)** — Docker, Helm, CLI flags, and troubleshooting.
- **[Kubernetes & Grafana Beyla eBPF Guide](./KUBERNETES_BEYLA.md)** — Deploying AINE and optional Beyla auto-discovery.
- **[Connecting Services & Telemetry](./CONNECTING_SERVICES.md)** — Integrating OTLP, manifests, and pull scrapers.
- **[Licensing FAQ](./LICENSING_FAQ.md)** — AGPL v3.0 overview and verified dependency licenses.
- **[Architecture Overview](../ARCHITECTURE.md)** — System layers and OSS/Enterprise build isolation.
