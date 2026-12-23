# All In Eye — Security, Privacy & High Availability Guide

## 1. Security Model & Self-Hosted Guarantee
- **Zero Phone-Home:** All In Eye runs 100% inside your network perimeter (Docker, Kubernetes, air-gapped VPC). No telemetry, topology data, or license beacons leave your infrastructure.
- **Least-Privilege Runtime:**
  - Official Docker image runs as non-root user `10001:10001` (`aine`).
  - Kubernetes manifests enforce `runAsNonRoot: true`, `readOnlyRootFilesystem: true`, `allowPrivilegeEscalation: false`, `seccompProfile: RuntimeDefault`, and `capabilities.drop: ["ALL"]`.
- **Metadata-Only Ingestion:** All In Eye stores architectural metadata (service names, tables, topics, normalized routes, latency aggregates) — never raw SQL row payloads, HTTP bodies, or message contents.

## 2. Authentication, RBAC & Proxy SSO
Enable RBAC in `aine.yaml` under `auth:`:
- **Roles:** `viewer` (read-only), `editor` (ingest, boards, snapshots), `admin` (workspaces, API tokens, topology reset, audit log).
- **Hashed API Tokens (Recommended):**
  - Manage revocable, optionally expiring API tokens via `POST /api/tokens`, `GET /api/tokens`, `DELETE /api/tokens/{id}`.
  - Raw tokens are returned once on creation (`nat_...`); only their **SHA-256** digest is stored in the `api_tokens` table.
  - Static tokens in `aine.yaml` also support `tokenHash` (SHA-256 hex) in addition to `${ENV_VAR}` expansion.
- **Trusted Reverse-Proxy SSO:**
  - When `trustedProxyHeaders: true` (for `oauth2-proxy`, Keycloak, Pomerium, Authelia, Cloudflare Access), **always** configure `trustedProxyCidrs` (e.g. `["10.0.0.0/8", "127.0.0.1/32"]`) so `X-Auth-*` headers are accepted exclusively from your ingress/proxy network.
- **Share Links with TTL:**
  - `POST /api/drafts/{id}/share` accepts optional `{"ttlHours": 24}` or `{"expiresAt": "..."}`. Expired or revoked links immediately return `404`.

## 3. HTTP Hardening & Secret Management
Configure `security:` in `aine.yaml`:
- **CORS Allowlist:** `corsAllowedOrigins` enforces strict origin matching (no wildcard `*` by default).
- **Security Headers:** Every response includes `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, and `Strict-Transport-Security` (when served over TLS or behind `X-Forwarded-Proto: https`).
- **Rate Limiting:** Per-IP token bucket (`rateLimitRps`, `rateLimitBurst`, plus dedicated `otlpRateLimitRps`/`otlpRateLimitBurst` for `/v1/traces`). Health probes (`/healthz`, `/readyz`) bypass rate limiting.
- **Secrets via Env or Files:** `aine.yaml` expands `${ENV_VAR}` and supports `*_file` paths (`security.jwtSecretFile`, `scrape.postgres[].passwordFile`, `scrape.rabbitmq[].passwordFile`, `scrape.kubernetes[].tokenFile`) for Kubernetes Secrets / Vault Agent mounts.

## 4. Privacy & PII Scrubbing
`internal/ingest/normalize.go` automatically scrubs PII before saving normalized HTTP routes, Redis cache keys, and RPC operation labels:
- Emails → `:email` / `<email>`
- International phone numbers → `:phone` / `<phone>`
- JWTs (`eyJ...`) → `:redacted` / `<jwt>`
- Known API keys (`sk_live_`, `ghp_`, `AKIA...`, `nat_...`) → `:redacted` / `<redacted>`
- UUIDs, numeric IDs, and long hex hashes → `:id` / `*`

## 5. Immutable Audit Log
Administrative and state-changing actions (`workspace.create`, `workspace.delete`, `topology.reset`, `token.create`, `token.revoke`, `draft.save`, `draft.delete`, `draft.share`, `draft.revoke_share`) are recorded in `audit_events` with `actor`, `role`, `authMethod`, `workspaceId`, `requestId`, and `remoteIp`.
Query via `GET /api/audit?workspace=...&action=...&limit=200` (requires `admin` role).

## 6. High Availability, Scaling & Operations
- **OTLP Scale:** Supports `OTLP/HTTP` (JSON, `application/x-protobuf`, `gzip`) on `:8080/v1/traces` and `OTLP/gRPC` (h2c) on `:4317`, buffered through an in-memory `BatchAggregator` (default `3s` flush + guaranteed flush on `SIGTERM`).
- **Multi-Replica HA (PostgreSQL):**
  - Run `replicas: 2+` with `PodDisruptionBudget` (`minAvailable: 1`).
  - Pull scrapers and Retention/TTL jobs coordinate via PostgreSQL `pg_try_advisory_lock` so only one leader replica executes background tasks.
- **Observability:**
  - `GET /healthz` — liveness probe.
  - `GET /readyz` — readiness probe verifying `db.PingContext` and reporting `dbSchemaVersion`.
  - `GET /metrics` — Prometheus exposition format (`atlas_http_requests_total`, `atlas_otlp_batches_total`, `atlas_rate_limited_total`, `atlas_topology_services`, `atlas_topology_edges`).
  - Structured logs via `log/slog` (`AINE_LOG_FORMAT=json`, `AINE_LOG_LEVEL=info|debug|warn|error`) with `X-Request-ID` correlation and automatic PostgreSQL DSN credential redaction.
- **Retention / TTL:** Configure `retention:` (`nodeTtl`, `snapshotTtl`, `auditTtl`, `cleanupPeriod`) to automatically purge stale entities and enforce data minimization policies.
