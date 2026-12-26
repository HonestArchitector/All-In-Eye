# All In Eye (AINE) — InfoSec & Procurement Brief

**Audience:** CISOs, Security Architects, Compliance, and Procurement Teams  
**Product:** All In Eye (`All-In-Eye-OSS`) — Self-Hosted Live Architecture Maps & In-Map Observability  
**Runtime:** Single static **Go 1.24** binary (`CGO_ENABLED=0`) with embedded **React 19** pure SVG web UI  
**Licensing:** Dual-licensed — **GNU AGPL v3.0** (OSS Core) / **Commercial Self-Hosted Enterprise** (offline Ed25519 license, zero phone-home)

---

## Executive Summary

All In Eye runs entirely inside your own Docker host, Kubernetes cluster, or air-gapped VPC. It discovers services, databases, caches, and message brokers from telemetry and manifests without loading external CDNs, remote fonts, analytics scripts, or telemetry beacons. Both **Inter** and **JetBrains Mono** fonts are self-hosted inside the binary via `@fontsource/*`.

> [!IMPORTANT]
> **Quick Security Posture:** Zero phone-home · Zero external asset loads · Non-root container (`10001:10001`) · Helm defaults to `auth.enabled: true`, `Secret`-backed `aine.yaml`, default-on `NetworkPolicy` & disabled SA token automount · Metadata-first persistence · `telemetry.storeRawLogs: false` by default · Best-effort PII scrubbing (incl. SQL `\'` literals, `token=`, `authorization:`/`cookie:` headers, URL userinfo & messaging/DB/peer labels) · YAML bomb AST guard · PostgreSQL TLS 1.2+ (blocks non-TLS `CleartextPassword` unless `sslMode: disable`) & verified `SCRAM-SHA-256` · `netguard` SSRF-hardened dialer (scrapers, webhooks & `mcp.HTTPSource`) · External URL sanitization · Configurable RBAC, hardened HS256 JWT (`>= 32`-byte secret), hashed API & share tokens, fail-closed OTLP/gRPC with optional TLS 1.2+ & rate limiting (HTTP & gRPC), and append-only audit logs (`36` actions).

---

## Data-Flow & Trust Boundary

```mermaid
flowchart LR
    subgraph Inbound["Inbound Sources (Customer Network)"]
        OTLP["OTLP Traces/Logs/Metrics<br/>HTTP :8080 · gRPC :4317"]
        YAML["Compose / K8s YAML<br/>& Iris facts.json"]
        Users["Operators & CI<br/>(Web UI · API · aine-pr)"]
    end

    subgraph AINE["AINE Trust Boundary (Non-Root 10001:10001)"]
        Edge["Edge Hardening<br/>CSP · HSTS · CORS Allowlist<br/>API + OTLP Rate Limit (HTTP & gRPC)<br/>10 MiB Cap · 2 MiB YAML AST Guard · 32 MiB Gzip"]
        Auth["Auth & RBAC<br/>SHA-256 Tokens · HS256 JWT (exp/nbf/iss/aud)<br/>Trusted Proxy SSO · /metrics RBAC/Port"]
        Scrub["Best-Effort PII Scrubber & Raw-Log Gate<br/>Drops Auth/Cookie/Query · SQL Masking<br/>storeRawLogs: false (Default)"]
        SQL[("SQLite / PostgreSQL<br/>Topology Metadata Only<br/>audit_events · Hashed Tokens & Shares")]
        Ring["Transient RAM RingBuffer<br/>2k Traces / 5k Logs / 1k Errors<br/>Bounded BatchAggregator · Cleared on Restart"]
    end

    subgraph Outbound["Optional Operator-Configured Outbound Only"]
        Scrapers["Pull Scrapers (opt-in)<br/>Kafka · RabbitMQ · PG (TLS 1.2+/SCRAM) · Docker · K8s"]
        Hooks["Webhooks (opt-in · SSRF-Hardened)<br/>Slack · Teams · Telegram · Generic"]
    end

    OTLP --> Edge
    YAML --> Edge
    Users --> Edge
    Edge --> Auth --> Scrub
    Scrub --> SQL
    Scrub --> Ring
    AINE -.->|"Only if configured<br/>in aine.yaml"| Scrapers
    AINE -.->|"Only if configured<br/>in aine.yaml"| Hooks
```

---

## Outbound Network Posture

All In Eye makes **zero hidden outbound calls** — no license phone-home, no usage beacons, no crash reporters, no automatic update checks, and no third-party CDN or font fetches.

Outbound connections occur **exclusively** when explicitly configured or invoked by an operator:

| Mechanism | Trigger | Purpose |
| :--- | :--- | :--- |
| **Pull scrapers** (`aine.yaml`) | Opt-in config | `scrape.kafka`, `scrape.rabbitmq`, `scrape.postgres` (TLS 1.2+ `SSLRequest` with `sslMode`: `disable`/`prefer` *(default)*/`require`/`verify-ca`/`verify-full` + `sslRootCert`, blocks `CleartextPassword` outside TLS unless `sslMode: disable`, and verifies `SCRAM-SHA-256` server signatures), `scrape.docker`, `scrape.kubernetes` query your internal infrastructure read-only. Config-loaded scrapers (Docker/Kafka/Postgres/RabbitMQ) route through `netguard` with bounded response reads. |
| **Notification webhooks** (`aine.yaml`) | Opt-in config | `notifications.webhooks` delivers drift and board review notifications (Slack, MS Teams, Telegram, generic HTTP/HTTPS) through a bounded concurrency queue and an **SSRF-hardened `netguard` dialer** (proxy disabled, DNS-rebinding defense by dialing validated literal IPs, max 3 redirects). Invalid, unspecified, multicast, and link-local/cloud-metadata IPs (`169.254.0.0/16`, `fe80::/10`, and IPv4-mapped IPv6 equivalents) are always blocked. `netguard.Policy` splits `AllowLoopback` and `AllowCGNAT` from `AllowPrivateNetworks` (all blocked by default unless explicitly permitted). |
| **Manual CLI invocations** | Operator / CI | `aine-pr` (optional `-aine-url`, GitHub/GitLab API PR comments), `aine-mcp -url` (optional HTTP API mode routed through `netguard` with a **`16 MiB`** response cap; otherwise reads DB directly), and `aine -generate-demo-otlp` (demo generator targeting a specified `/v1/traces` URL). |

---

## What AINE Stores vs. Never Stores (Data Boundary)

| Storage Tier | What Is Held | What Is **Never** Stored | Retention / Clearing |
| :--- | :--- | :--- | :--- |
| **SQLite / PostgreSQL** *(persisted)* | Topology metadata only: service/container/sub-resource names, directed edges & RED aggregates, normalized routes/keys, code `facts.json` snapshots, planning boards/comments/flows, layouts, **SHA-256 hashed** `nat_...` API tokens, **`sha256:`-hashed** board share tokens (never inside `payload_json`), and append-only `audit_events`. | Raw SQL query result rows, HTTP request/response bodies, message broker payloads, plaintext `nat_...` API tokens, or plaintext share tokens. | Controlled via `retention.nodeTtl`, `snapshotTtl`, `auditTtl`, and explicit workspace/topology reset APIs. |
| **In-Memory `RingBuffer`** *(transient RAM only)* | Normalized OTLP trace spans (JSON, Protobuf, and gRPC) and log records. With **`telemetry.storeRawLogs: false`** *(default)*: only a **strict architectural attribute allowlist** (29 keys) is kept, stacktraces are stripped, log bodies are replaced with `"[redacted: telemetry.storeRawLogs=false]"`, error span `ErrorMessage` is replaced with `error.type` / `exception.type` (or `"span error"`) and cleared on non-error spans, and `TraceID`, `SpanID`, `Operation`, and `ErrorMessage` are UTF-8-safely truncated to `512` runes. Opt-in `storeRawLogs: true` (`AINE_STORE_RAW_LOGS=true\|1`) enables PII-scrubbed bodies/stacktraces UTF-8-safely truncated to `2048` runes. Defaults: `MaxWorkspaces=256`, `MaxTraces=2000`, `MaxSpansPerTrace=256`, `MaxLogs=5000`, `MaxErrorGroups=1000`, `MaxAttributesPerItem=32`, `MaxAttributeValueLen=512`. | Not written to disk. **`POST /v1/metrics`** is parsed and discarded (only an ingested count is returned). Sensitive headers (`authorization`, `cookie`, `set-cookie`, `url.query`) are dropped before buffering. | Evicted FIFO at ring bounds and **cleared completely** on process restart or reset. Synthetic `-demo` data stays readable via `RecordDemoData`. |

---

## Best-Effort PII Scrubbing (`backend/internal/ingest/normalize.go`)

Before normalized HTTP routes, Redis keys, trace span attributes/errors, or OTLP log bodies enter the ring buffer or database, `normalize.go` and `otlp_telemetry.go` drop sensitive headers, sanitize URLs/SQL, and apply `ScrubPII`:

- **Always-dropped attributes:** `http.request.header.authorization`, `http.request.header.cookie`, `http.response.header.set-cookie`, and `url.query`.
- **URL & SQL sanitization:** Query strings (`?...`) are stripped from `url.full`, `http.url`, and HTTP routes (`StripURLQuery`). SQL single-quoted string literals (including both `''` and MySQL-style `\'` escaped quotes), numeric comparisons, and numeric tokens inside `IN (...)` / `VALUES (...)` are masked to `?` (`SanitizeSQLStatement`).
- **Topology identifier scrubbing (`otlp.go`):** `ScrubPII` is applied to messaging destinations (`messaging.destination.name` / `messaging.destination`), database table/collection names (`db.collection.name`, `db.sql.table`, extracted SQL table, `db.name`), peer service names (`peer.service`, `server.address`, `net.peer.name`, `network.peer.address`), and RPC operation labels.
- **Redacted classes (`ScrubPII`):**
  - PEM private key blocks (`<private_key>`) and DSN credentials (`user:<redacted>@`).
  - JSON Web Tokens (`<jwt>`) and `Bearer` / `Basic` Authorization headers (`<redacted>`).
  - API keys & tokens (`sk_live_`, `sk_test_`, `pk_live_`, `sk-proj-`, `sk-ant-`, `AIza...`, `ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `glpat-`, `xox[baprs]-`, `xapp-`, `SG....`, `AKIA...`, `nat_...` → `<redacted>`).
  - Key-value secrets (`password`, `passwd`, `pwd`, `api_key`, `access_token`, `refresh_token`, `client_secret`, `secret`, `token=`) and inline header strings (`authorization:`, `cookie:` / `set-cookie:`), plus URL userinfo redaction (`<redacted>`).
  - Emails (`<email>`), Luhn- and IIN-validated payment card PANs (`<pan>`), international `+` phones and non-`+` Russian mobile phones (`<phone>`).
  - Russian SNILS (`<snils>`), context-prefixed Russian INN (`<inn>`), and IPv4 / validated IPv6 addresses (`<ip>`).
- **Route & key normalization:** UUIDs, numeric IDs, and 16+ char hex hashes collapse to `:id` (HTTP routes) or `*` (Redis keys); redacted classes collapse to `:email`, `:phone`, `:redacted`, or `*`.

> [!NOTE]
> Regex-based scrubbing is **best-effort defense-in-depth, not a certified DLP engine**. If your workloads emit regulated data in free-form attributes or logs (for example, unprefixed national IDs, custom proprietary tokens, or sensitive names/addresses), apply upstream redaction and filtering in your **OpenTelemetry Collector** before forwarding telemetry to AINE.

---

## Security Controls Summary

| Domain | Verified OSS Controls | Operational Requirement / Note |
| :--- | :--- | :--- |
| **Authentication & RBAC** | Roles: `viewer`, `editor`, `admin` with workspace scoping (`X-Atlas-Workspace`). **SHA-256 hashed** DB API tokens (`nat_...`) with optional TTL & instant revocation; static `tokenHash` entries. **HS256 JWT** (`jwtSecret` / `jwtSecretFile`) with mandatory `exp` (`now < exp`), optional `nbf`, and optional `auth.jwtIssuer` (`iss`) / `auth.jwtAudience` (`aud`, string or array). **Trusted Reverse-Proxy SSO** (`X-Auth-*`). Comment authors on `POST /api/drafts/{id}/comments` bind strictly to the authenticated principal (`p.Subject`, fallback `p.Email`) when `auth.enabled: true` (comments capped at **`4096` runes**). | Whenever `auth.trustedProxyHeaders: true` is enabled, `auth.trustedProxyCidrs` **must** be configured (server refuses to start otherwise). `X-Forwarded-For` is walked **right-to-left** skipping configured `trustedProxyCidrs` — honored for `clientIP()` rate limiting even when `auth.enabled: false`. |
| **Share Links** | Cryptographically random **24-byte (48-hex-char)** tokens returned once at creation, stored exclusively as `sha256:` digests in `drafts.share_token` (never in `payload_json`, stripped from `draft_versions` snapshots on save, read, and restore, and never exposed by list/get/public responses), with optional TTL, rotation, and instant revocation. | Public `GET /api/share/{token}` returns an **empty topology** for `blank` boards and strips `Service.Catalog`, `HasSnapshot`, and `SnapshotVersion` for `fork` boards. |
| **HTTP, gRPC, YAML & URL Safety** | Strict CSP (`script-src 'self'`, `font-src 'self' data:`, `frame-ancestors 'none'` unless `embedAllowedOrigins` is set; `/api/embed/svg` serves `default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:`), `nosniff`, `Referrer-Policy`, `Permissions-Policy`, HSTS on TLS, explicit CORS allowlist, and `redactDSN` masking in `log/slog` JSON logs. `otlp_grpc` fails closed when `authFn == nil` and supports optional TLS 1.2+ alongside `h2c` for local/mesh deployments. Per-IP token-bucket rate limiting with a dedicated OTLP bucket across **HTTP `/v1/traces`, `/v1/logs`, `/v1/metrics`, and gRPC `:4317`** (gRPC returns status `8` / `RESOURCE_EXHAUSTED` before reading the body). **`10 MiB`** global body cap, **`2 MiB`** cap on `/api/ingest/compose` & `/api/ingest/k8s` with AST-level YAML bomb guard (depth `32`, `25,000` cumulative nodes, `32` cumulative aliases, `50,000` estimated expanded nodes, no nested aliases inside anchored subtrees, `1` Compose doc / `200` K8s docs), **`32 MiB`** decompressed gzip ceiling, and bounded `BatchAggregator`. External catalog URLs (`RepoURL`, `RunbookURL`, `DashboardURL`) are sanitized server-side (`sanitizeExternalURL`) and client-side (`safeExternalUrl`, strictly `http:`/`https:` with non-empty hostname) and rendered with `rel="noopener noreferrer"`. | Terminate TLS at your ingress/proxy, service mesh, or `otlp_grpc` TLS listener; restrict `corsAllowedOrigins` and `embedAllowedOrigins` to explicit internal hostnames. |
| **Outbound SSRF & Scraper TLS** | Shared `internal/netguard` dialer validates `http`/`https` schemes, disables ambient `HTTP_PROXY`/`HTTPS_PROXY` bypass, resolves and checks every IP, dials the validated literal IP (DNS-rebinding defense), limits webhook redirects to `3`, and always blocks invalid/unspecified/multicast/link-local/cloud-metadata IPs (`169.254.0.0/16`, `fe80::/10`, IPv4-mapped IPv6). `netguard.Policy` splits `AllowLoopback` and `AllowCGNAT` from `AllowPrivateNetworks` (default-deny). Config-loaded scrapers (Docker/Kafka/Postgres/RabbitMQ) and `mcp.HTTPSource` (`16 MiB` response cap) route through `netguard`. PostgreSQL scraper uses pure-stdlib TLS 1.2+ (`sslMode`: `disable`, `prefer` *[default]*, `require`, `verify-ca`, `verify-full`, `sslRootCert`), blocks `CleartextPassword` outside TLS unless `sslMode: disable`, warns on `prefer` downgrade / unverified TLS, and verifies `SCRAM-SHA-256` server signatures (`AuthenticationSASLFinal`). | Use `sslMode: verify-full` with `sslRootCert` for production PostgreSQL scraping; keep `allowPrivateWebhooks: false` unless targeting internal chat/alert servers. |
| **Metrics Endpoint** | `GET /metrics` (Prometheus exposition) requires **`viewer` role** when `auth.enabled: true` (open only when `auth.enabled: false`). | For credential-free internal scraping, enable the optional dedicated listener via `security.metricsAddr` in `aine.yaml`, `-metrics-addr`, or `AINE_METRICS_ADDR` (e.g., `:9090`) and restrict it with a Kubernetes `NetworkPolicy`. |
| **Audit & Retention** | Append-only `audit_events` table covering **36 audited action strings** (see [`SECURITY.md`](./SECURITY.md#6-append-only-audit-log) for the full list across workspaces, topology resets, tokens, local auth & users/invites, drafts/locks/shares, flows, snapshots, ownership/catalog ingests, `+ Connect`, and drift digests), queryable by `admin` via `GET /api/audit`. Configurable `nodeTtl`, `snapshotTtl`, and `auditTtl`. | `audit_events` is append-only in application logic (pruned only via configured `auditTtl`), not hardware-backed WORM storage. For strict WORM immutability, apply DB-level `REVOKE UPDATE, DELETE` or stream logs to an external SIEM. |
| **Container & K8s Posture** | Static `CGO_ENABLED=0` Go binary on `alpine:3.21` (`Dockerfile` copies `package.json`/`package-lock.json` and runs `npm ci`), non-root user **`10001:10001`**, `runAsNonRoot: true`, `readOnlyRootFilesystem: true`, `allowPrivilegeEscalation: false`, `seccompProfile.type: RuntimeDefault`, `capabilities.drop: ["ALL"]`. Raw K8s manifest pins `:1.0.0` with `automountServiceAccountToken: false`; Helm chart adds optional `image.digest`, defaults to **`auth.enabled: true`**, stores `aine.yaml` in a Kubernetes **`Secret`** (with `existingSecret` option), warns loudly on non-loopback unauthenticated binds, defaults `automountServiceAccountToken: false` & `rbacReadCluster: false`, and enables a default **`NetworkPolicy`** (ingress `httpPort`/`otlpGrpcPort`, egress DNS `53` + `egressAllowCIDRs`). Secret values load via `${ENV_VAR}` and `*_file` mounts. | Pin base image `@sha256` digests in CI/release builds (not yet baked into `Dockerfile`; Helm supports `image.digest`). Optional **Grafana Beyla** eBPF auto-discovery runs as a separate `DaemonSet` — AINE itself stays unprivileged. |
| **Tenant / Data Isolation** | OSS enforces **application-level workspace isolation** across API handlers and SQL queries. | Database-enforced **PostgreSQL Row-Level Security (RLS)** (`SET LOCAL app.workspace_id`) is provided in the optional Self-Hosted Enterprise edition. |

---

## Optional Self-Hosted Enterprise Compliance Additions

For regulated environments or corporate procurement mandates requiring non-AGPL licensing and centralized governance, the optional **Self-Hosted Enterprise** edition adds:

- **Identity & Access:** Native **OIDC JWKS (`RS256` / `ES256`)** validation and **SCIM 2.0** directory provisioning.
- **Database & Fleet Governance:** **PostgreSQL Row-Level Security (RLS)** (`SET LOCAL app.workspace_id`) and **Multi-Cluster Federation**.
- **Integrations:** **Cloud Managed Scrapers** (AWS / GCP / Azure), **Remote HTTP/SSE MCP** server, and **Iris SDK** integration.
- **Procurement & Operations:** **Commercial non-AGPL license**, **offline Ed25519 license verification** (still zero phone-home), **air-gapped deployment bundle**, and **SLA support**.

---

## Related Documentation

- **[Security, Privacy & HA Guide](./SECURITY.md)** — Detailed configuration, `aine.yaml` hardening checklist, and PostgreSQL HA.
- **[Licensing FAQ & Dependency Summary](./LICENSING_FAQ.md)** — AGPL v3.0 scenarios, dual-licensing boundary, and verified dependency licenses.
- **[Architecture Overview](../ARCHITECTURE.md)** — Package boundaries, data flow, and OSS vs. Enterprise build-tag isolation.
- **[Kubernetes & Grafana Beyla eBPF Guide](./KUBERNETES_BEYLA.md)** — Deploying AINE and optional Beyla eBPF DaemonSet safely on Kubernetes.
