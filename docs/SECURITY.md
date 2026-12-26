# All In Eye — Security, Privacy & High Availability Guide

All In Eye is built from the ground up for **self-hosted, zero-trust engineering environments**. Your topology, service catalog, and telemetry metadata never leave your network perimeter.

---

## 1. Security & Privacy Architecture

Every HTTP and OTLP request passes through a deterministic chain of defense-in-depth controls before anything enters in-memory buffers or the database:

```mermaid
flowchart TB
    Client["Callers<br/>(Web UI · OTel Collector · Beyla · CI/CD)"] --> Edge

    subgraph Edge["1. Edge Hardening (internal/api/security.go · otlp_grpc.go)"]
        Headers["Security Headers<br/>CSP · HSTS · X-Frame-Options · nosniff"]
        CORS["Strict CORS Allowlist<br/>(corsAllowedOrigins)"]
        Rate["Per-IP Token-Bucket Rate Limiter<br/>(API Bucket + OTLP Bucket across /v1/traces,<br/>/v1/logs, /v1/metrics & gRPC :4317)"]
        Caps["Size, YAML & Compression Ceilings<br/>10 MiB Global Cap · 2 MiB YAML Cap (AST Guard)<br/>32 MiB Gzip Ceiling (Header & Magic-Byte Detection)"]
    end

    subgraph AuthN["2. Authentication & RBAC (internal/auth)"]
        Methods["Local Auth (PBKDF2 · HttpOnly Session · CSRF)<br/>SHA-256 Hashed DB Tokens (nat_...)<br/>HS256 JWT (>=32B Secret · Mandatory exp · Optional nbf/iss/aud)<br/>Trusted Proxy SSO (trustedProxyCidrs Required)"]
        RBAC["Role & Workspace Enforcement<br/>viewer · editor · admin + X-Atlas-Workspace<br/>GET /metrics: viewer or Dedicated -metrics-addr"]
        Methods --> RBAC
    end

    subgraph Privacy["3. Privacy-by-Design Ingest (internal/ingest · internal/telemetry)"]
        PII["Best-Effort PII Scrubber & Normalizer<br/>Redacts Keys · DSNs · JWTs · Secrets · PANs<br/>Emails · Phones · SNILS/INN · IPs · SQL Literals<br/>Messaging/DB/Peer Labels · Drops Auth/Cookie/Query"]
        Bounds["Bounded Buffering & Raw-Log Gate<br/>telemetry.storeRawLogs: false (Default)<br/>Bounded RingBuffer & BatchAggregator Workers"]
        PII --> Bounds
    end

    subgraph Outbound["4. Outbound & UI Safety (internal/netguard · internal/notify · web/src/domain/url.ts)"]
        SSRF["Shared SSRF Guard (SafeDialer)<br/>Scrapers · mcp.HTTPSource · Webhooks<br/>DNS Rebinding Defense · Proxy Disabled<br/>Split Loopback/CGNAT/Private · Metadata Blocked"]
        URLSafe["External URL Sanitization<br/>http:/https: Only · noopener noreferrer<br/>(K8s Annotations & Web UI Catalog Links)"]
    end

    subgraph Persistence["5. Hardened Storage & HA (Non-Root 10001:10001)"]
        DB[("PostgreSQL HA / SQLite<br/>TLS 1.2+ Scraper & SCRAM-SHA-256 Verified<br/>pg_try_advisory_lock Leader Election<br/>App-Level Workspace Isolation (RLS in Enterprise)")]
        Audit["Append-Only Audit Log<br/>(audit_events · 36 Action Strings)"]
        TTL["Automated TTL Retention<br/>(nodeTtl · snapshotTtl · auditTtl)"]
    end

    Edge --> AuthN
    AuthN --> Privacy
    Privacy --> DB
    AuthN --> Audit
    AuthN -.->|"Opt-In Only"| Outbound
    TTL --> DB
```

### Core Guarantees

- **Zero Phone-Home:** All In Eye runs 100% inside your own Docker host, Kubernetes cluster, or air-gapped VPC. No telemetry, topology data, or external beacons leave your infrastructure. Both UI fonts (**Inter** and **JetBrains Mono**) are bundled inside the binary via `@fontsource/*` with zero external CDN requests.
- **Least-Privilege Runtime & Build Hygiene:**
  - The `Dockerfile` installs frontend dependencies strictly from the lockfile (`COPY web/package.json web/package-lock.json ./` + `RUN npm ci`) and runs the final static Go binary as non-root user `10001:10001` (`aine`). Base image tags in the `Dockerfile` are **not** currently digest-pinned; pinning `@sha256` digests in CI/release builds (for example, via Renovate or Dependabot) is recommended.
  - Kubernetes manifests (`deploy/k8s/aine-deployment.yaml`) pin the `:1.0.0` release tag, default `automountServiceAccountToken: false` (enable only for in-cluster Kubernetes API scraping), and enforce `runAsNonRoot: true`, `readOnlyRootFilesystem: true`, `allowPrivilegeEscalation: false`, `seccompProfile.type: RuntimeDefault`, and `capabilities.drop: ["ALL"]`.
  - The Helm chart (`deploy/helm/aine/`) adds optional `image.digest` pinning (renders `repository@digest` when set), defaults to **`auth.enabled: true`**, stores `aine.yaml` in a Kubernetes **`Secret`** (with an `existingSecret` option) rather than a plain `ConfigMap`, warns loudly on non-loopback unauthenticated binds, defaults `serviceAccount.automountServiceAccountToken: false` and `serviceAccount.rbacReadCluster: false`, and enables a default **`NetworkPolicy`** (`networkPolicy.enabled: true`) restricting ingress to `service.httpPort` (`8080`) / `service.otlpGrpcPort` (`4317`) (optionally scoped via `networkPolicy.ingressNamespaces`) and egress to DNS port `53` UDP/TCP (`networkPolicy.egressAllowDNS: true`) plus explicit `networkPolicy.egressAllowCIDRs`.
- **Metadata-First Persistence & Opt-In Raw Telemetry:** The database stores architectural metadata (service names, tables, topics, normalized routes, RED latency/error aggregates) — **never** raw SQL result rows, HTTP request/response bodies, or message payloads. Live trace/log inspection lives strictly in a bounded in-memory `RingBuffer`, and raw log bodies and stacktraces are stripped by default (`telemetry.storeRawLogs: false`).

---

## 2. Authentication, RBAC & Reverse-Proxy SSO

Enable authentication in `aine.yaml` under `auth:` (`enabled: true`).

### Role-Based Access Control (RBAC)

| Role | Typical Users / Systems | Permitted Operations |
| :--- | :--- | :--- |
| **`viewer`** | Engineers, PMs, stakeholders, Prometheus scrapers | Read live topology, findings, bindings, telemetry hub, release diffs, drafts, `GET /metrics` (when `auth.enabled: true`), and add board comments. |
| **`editor`** | OTLP collectors, Beyla, CI/CD, architects | All `viewer` permissions plus OTLP/Compose/K8s ingestion, `facts.json` snapshots, layout saves, board editing/sharing, and release snapshots. |
| **`admin`** | Platform & security engineers | All `editor` permissions plus workspace creation/deletion, API token management, topology reset, manual `+ Connect` target management (`/api/connect/*`), manual scrape triggers (`POST /api/scrape/run`), webhook tests, and audit log queries. |

### Workspace Isolation (OSS vs. Enterprise)

- **OSS Core** enforces **application-level workspace isolation** across API handlers and SQL queries (`WHERE workspace_id = ?`), scoped by `X-Atlas-Workspace` (or `?workspace=`) and each principal's allowed `workspaces` list.
- **Self-Hosted Enterprise** (optional commercial edition) adds database-enforced **PostgreSQL Row-Level Security (RLS)** (`SET LOCAL app.workspace_id`) for defense-in-depth multi-tenant isolation. (In OSS PostgreSQL migrations, the `workspace_isolation` RLS policy is already defined on workspace-scoped tables including `scrape_targets` and permits access when `app.workspace_id` is unset; setting `app.workspace_id` per transaction is handled in Enterprise.)

### Hashed API Tokens (Recommended for Automation)

Create revocable, optionally expiring API tokens via the API:
- `POST /api/tokens` — returns the raw secret (`nat_...`) **exactly once**; only its **SHA-256** digest is stored in the `api_tokens` table. Supports `role`, `workspaces`, and `ttlHours` / `expiresAt`.
- `GET /api/tokens` — lists token metadata (ID, name, prefix, role, expiration) without exposing secrets.
- `DELETE /api/tokens/{id}` — immediately revokes a token.

Static tokens declared in `aine.yaml` also support `tokenHash` (hex-encoded SHA-256 digest) in addition to `${ENV_VAR}` expansion.

### HS256 JWT Hardening

When using `auth.jwtSecret` (or `security.jwtSecretFile`), HS256 JWT verification enforces:
- **Strict algorithm check:** only `alg: "HS256"` is accepted, with constant-time HMAC-SHA256 signature verification.
- **Minimum secret length:** `JWTSecret` enforces **`>= 32` bytes**.
- **Mandatory expiration (`exp`):** tokens without `exp` or where `now >= exp` are rejected.
- **Optional `nbf` check:** when `nbf` is present and `now < nbf`, the token is rejected.
- **Optional issuer & audience validation:** set `auth.jwtIssuer` (validates `iss`) and `auth.jwtAudience` (validates `aud`, accepting either a single string or a JSON array of strings).

```yaml
auth:
  enabled: true
  jwtIssuer: "https://idp.internal.example"
  jwtAudience: "all-in-eye"

security:
  jwtSecretFile: "/var/run/secrets/aine/jwt-secret"
```

### Local Authentication & Session Security

For small self-hosted teams that do not run an external SSO proxy, All In Eye supports optional local email/password accounts with server-side browser sessions. It is **disabled by default** so open single-team Docker mode (`auth.enabled: false`) remains completely unchanged.

Enable it either in `aine.yaml` (requires both `auth.enabled: true` and `auth.localAuth.enabled: true`) or via the environment variable `AINE_LOCAL_AUTH=1` (or `true`, which automatically turns on `auth.enabled` as well):

```yaml
auth:
  enabled: true
  localAuth:
    enabled: true        # env override: AINE_LOCAL_AUTH=1
    sessionTtl: "168h"   # absolute session lifetime (7 days)
    idleTtl: "24h"       # sliding idle timeout
    inviteTtl: "72h"     # default invite link lifetime (capped at 168h)
    cookieSecure: "auto" # "auto" | "true" | "false"
```

| Control | Implementation Details |
| :--- | :--- |
| **Password Hashing** | Pure Go stdlib `crypto/pbkdf2` (`PBKDF2-HMAC-SHA256`, PHC format `$pbkdf2-sha256$i=600000$<salt>$<hash>`), **`600,000` iterations** (verifier accepts `100,000`–`2,000,000`), `16`-byte CSPRNG salt, `32`-byte derived key, password length `10` runes min / `128` bytes max. Verified with `subtle.ConstantTimeCompare`, a startup-generated dummy hash for timing-safe failed logins, and a bounded CPU semaphore (`max(2, min(GOMAXPROCS, 8))`). |
| **Session Cookies** | `aine_session` cookie set with `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` derived from `cookieSecure` (`auto` trusts direct TLS or `X-Forwarded-Proto: https` **strictly** when `r.RemoteAddr` matches `auth.trustedProxyCidrs`). Raw `32`-byte CSPRNG tokens are rotated on setup/login/invite-accept and stored solely as **SHA-256** hex digests in `user_sessions`. |
| **Expiry, Pruning & Revocation** | Absolute `sessionTtl` (default `168h`) and idle `idleTtl` (default `24h`, `last_seen_at` updated at most every `5m`). An hourly background pruner (`StartSessionPruner`) deletes expired, idle, or revoked rows. Logging out revokes the current session immediately; disabling a user, changing their role or workspace list, resetting their password, or deleting the account revokes **all** active sessions for that user immediately. |
| **CSRF Protection** | Enforced on `POST /api/auth/setup`, `POST /api/auth/login`, `POST /api/auth/logout`, `POST /api/auth/invites/accept`, and every mutating request (`POST`, `PUT`, `PATCH`, `DELETE`) authenticated via the `aine_session` cookie. Requires both **`X-AINE-CSRF: 1`** and a same-origin `Origin` or `Referer` header (`Origin: null` and missing headers are rejected; `X-Forwarded-Proto` / `X-Forwarded-Host` are honored only from `trustedProxyCidrs`). API bearer tokens (`Authorization: Bearer`, `X-Atlas-Token`), JWTs, Proxy SSO, and OTLP ingest are unaffected. |
| **Rate Limiting** | Dedicated per-IP limiter (`10 req/min`, burst `10`, bounded `10,000` buckets) across auth endpoints, plus a bounded per-email sliding-window failed-login tracker (**`5` failed attempts / `15m`**, max `10,000` entries). Excess requests receive `429 Too Many Requests` with `Retry-After`. |
| **First-Admin Bootstrap & Invites** | When zero local users exist, `POST /api/auth/setup` atomically creates the first `admin` account (subsequent calls return `409 already_initialized`). Admins issue single-use expiring invites via `POST /api/users/invites` (`inviteTtl` default `72h`, max `168h`, optional pre-bound `email`, `role`, and `workspaces`). Only the SHA-256 hash is stored and the raw token / `/?invite=...` link is returned **exactly once**. `GET /api/auth/invites/{token}` previews validity; `POST /api/auth/invites/accept` redeems atomically (`404` / `410` / `400` / `409` on missing, revoked, used, expired, mismatched, or duplicate accounts). Demoting, disabling, or deleting the last active admin fails closed with `409 last_admin`. |
| **Strict Proxy SSO Separation** | Trusted reverse-proxy headers (`trustedProxyHeaders: true`) construct a `proxy-sso` principal directly without querying or merging into the local `users` table. An upstream `X-Auth-Email` header never automatically merges into or takes over a local `admin` account. |

> [!NOTE]
> **OSS vs. Enterprise Boundary:** Local Auth is designed for small self-hosted teams without an external identity provider. **Native OIDC/SAML JWKS**, **SCIM 2.0** provisioning, **PostgreSQL RLS** enforcement, **SSO-only / MFA** policies, and **SIEM audit export** remain in **Self-Hosted Enterprise**.

### Multi-user Boards & Presence Limits

Planning boards support lightweight multi-user collaboration with deterministic concurrency controls and bounded in-memory presence:

- **Optimistic Concurrency (`revision`):** Drafts carry a monotonic integer `revision`. Saving edits, changing approval status, or restoring a previous version against a stale revision returns **`409 Conflict`** (`code: "revision_conflict"`, `currentRevision`, and the latest `draft`), enabling the UI to offer **Reload** or **Fork** without silently overwriting a teammate's work.
- **Single-Node Presence & Advisory Soft Locks (`BoardPresenceHub`):** Active viewer avatars and advisory edit locks are tracked in memory per `(workspaceID, draftID)` via `POST`/`DELETE /api/drafts/{id}/presence` (`viewer` role) and `POST`/`DELETE /api/drafts/{id}/lock` (`editor` role). Contended lock attempts return **`409 Conflict`** (`code: "board_locked"`). Forced lock takeover (`force: true`) and forced release (`?force=true`) are recorded in `audit_events`.
  - **Hard bounds:** **`256`** workspaces, **`200`** boards per workspace, **`64`** participants per board, **`45s`** presence entry TTL, and **`90s`** advisory edit lock TTL. Presence state is **ephemeral single-node memory** and is not synchronized across multiple HA replicas.
  - **Workspace & draft validation:** Both presence heartbeats and lock acquisitions verify that the target draft exists in the active workspace (`404` otherwise).
- **Canvas Comment Pins:** Optional `(x, y)` pin coordinates on board comments must be supplied together as finite numbers within **`[-100000, 100000]`** (comments remain capped at `500` per draft, `4096` runes, and `256`-byte `targetId`). Comment mutations (`UpdateDraftComments`) update **only** the comments slice inside a transaction — non-clobbering against concurrent layout edits and **without incrementing `revision`**.
- **Read-Only Playground Isolation:** In `-playground` mode, `rejectPlaygroundRequest` rejects both reads and writes with **`403 Forbidden`** on `/api/users/*`, `/api/sessions/*`, `/api/invites/*`, `/api/auth/setup`, `/api/auth/login`, `/api/auth/logout`, `/api/auth/invites/*`, and `/api/drafts/{id}/presence` & `/lock`.

### Trusted Reverse-Proxy SSO

Integrate with `oauth2-proxy`, Keycloak, Pomerium, Authelia, or Cloudflare Access by setting `auth.trustedProxyHeaders: true` (`X-Auth-User`, `X-Auth-Email`, `X-Auth-Role`, `X-Auth-Groups`, `X-Auth-Workspaces`).

> [!CAUTION]
> Whenever `auth.trustedProxyHeaders: true` is enabled, **always** configure `auth.trustedProxyCidrs` (for example, `["10.0.0.0/8", "127.0.0.1/32"]`). The server **refuses to start** if `trustedProxyHeaders: true` is set with an empty `trustedProxyCidrs` list, and `IsTrustedProxy` fails closed so `X-Auth-*` and `X-Forwarded-For` headers are accepted **exclusively** from your reverse proxy or ingress controller. When resolving client IPs for rate limiting and audit logs, `X-Forwarded-For` is walked **right-to-left**, skipping configured `trustedProxyCidrs` so spoofed leftmost header values cannot bypass per-IP controls. `auth.trustedProxyCidrs` is also honored for `clientIP()` resolution **even when `auth.enabled: false`** (useful when deploying behind a reverse proxy in open single-team mode).

### Authenticated Comment Author Binding

When `auth.enabled: true`, `POST /api/drafts/{id}/comments` ignores any client-supplied `author` field and binds the comment author strictly to the authenticated principal (`p.Subject`, falling back to `p.Email`, then `"architect"`). Board comment text is also capped at **`4096` runes**.

### Hashed & Scoped Read-Only Share Links

Editors can share a read-only planning board for RFCs or ADRs without opening the entire platform:
- `POST /api/drafts/{id}/share` generates a cryptographically random **24-byte (48-hex-character)** token and returns the plaintext token **exactly once**. Accepts optional `{"ttlHours": 24}` or `{"expiresAt": "2026-12-31T00:00:00Z"}`.
- **Digest-only storage:** Only the `sha256:` hex digest is persisted in `drafts.share_token` (incoming share lookups always hash the raw token unconditionally). Share tokens and `isShared` flags are **never** written into `payload_json`, and are stripped from `draft_versions` snapshots on save, read, and restore, as well as from list, get, and public share-view responses (which expose only the derived `isShared` boolean).
- **Rotation & revocation:** Calling `POST /api/drafts/{id}/share` again rotates the token and invalidates the previous link. `DELETE /api/drafts/{id}/share` revokes access immediately; expired or revoked tokens return `404`.
- **Scoped public view (`GET /api/share/{token}`):**
  - **`blank` boards** return an **empty topology** (no workspace services, containers, or edges).
  - **`fork` boards** return the workspace topology with `Service.Catalog`, `HasSnapshot`, and `SnapshotVersion` stripped from every service.

---

## 3. HTTP Hardening, Metrics & Secret Management

Configure `security:` in `aine.yaml`:

- **Strict CORS Allowlist (`corsAllowedOrigins`):** Enforces exact origin matching. Wildcard `*` is never enabled by default (when `auth.enabled: false`, only `localhost` / `127.0.0.1` dev origins are permitted automatically).
- **Security Headers:** Every response sets `Content-Security-Policy` (`default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` (relaxed to `frame-ancestors` only on `?embed=1` and `/api/embed/svg` when `embedAllowedOrigins` is explicitly configured), `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, and `Strict-Transport-Security` (`max-age=31536000; includeSubDomains`, emitted only over direct TLS or when `X-Forwarded-Proto: https` arrives from a CIDR listed in `auth.trustedProxyCidrs`).
  - `/api/embed/svg` serves a stricter dedicated CSP (`default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:`) and enforces bounded canvas width.
- **OTLP/gRPC Authentication & Transport (`otlp_grpc.go`):** Fails closed when `authFn == nil` (never silently accepts unauthenticated RPCs if misconfigured) and supports optional TLS (`MinVersion: tls.VersionTLS12`) alongside `h2c` for local or service-mesh deployments.
- **Rate Limiting (API + All OTLP Transports):** Per-IP token bucket (`rateLimitRps`, `rateLimitBurst`) with a separate higher-throughput OTLP bucket (`otlpRateLimitRps`, `otlpRateLimitBurst`) applied across **all** OTLP endpoints:
  - HTTP `POST /v1/traces`, `POST /v1/logs`, and `POST /v1/metrics` (returns `429 Too Many Requests` with `Retry-After: 1`).
  - gRPC `:4317` `TraceService/Export` (returns gRPC status **`8` / `RESOURCE_EXHAUSTED`** **before reading the request body**).
  - Health probes (`/healthz`, `/readyz`, `/api/health`) bypass rate limiting so orchestrators never receive `429`.
- **Body Size, YAML Bomb Guard & Decompression Ceilings:**
  - Global HTTP endpoints enforce a **`10 MiB`** body limit via `http.MaxBytesReader`.
  - **`POST /api/ingest/compose`**, **`POST /api/ingest/k8s`**, **`POST /api/ingest/codeowners`**, and **`POST /api/ingest/catalog`** enforce a stricter **`2 MiB`** HTTP body limit (`readLimitedBodyN`) and require **`RoleEditor`**. `CODEOWNERS` parsing additionally enforces a **`10,000`-line cap** and linear-time wildcard matching (no regex backtracking).
  - **`PATCH /api/services/{id}/owner`** requires **`RoleEditor`**, enforces a **`16 KiB`** body cap and a **`128`-rune owner limit**, converts `\r`, `\n`, and `\t` to spaces while stripping remaining ASCII control characters, and locks manual overrides (`ownerLocked: true`) against automated re-ingest (saving an empty string clears and unlocks the field).
  - Before decoding, `backend/internal/ingest/yaml_guard.go` walks raw `yaml.Node` ASTs **without expanding aliases** to block billion-laughs / YAML bomb DoS payloads on Docker Compose, Kubernetes YAML, and Backstage `catalog-info.yaml` imports:

  | YAML Guard Control | Limit |
  | :--- | :--- |
  | **Max payload size** | `2 MiB` |
  | **Max document count** | `1` *(Docker Compose)* · `200` *(Kubernetes & Backstage catalog multi-doc)* |
  | **Max nesting depth** | `32` |
  | **Max AST nodes** | `25,000` *(cumulative across payload)* |
  | **Max aliases** | `32` *(cumulative across payload; cyclic nodes & nested aliases inside anchored subtrees are rejected)* |
  | **Max expanded nodes** | `50,000` *(estimated bottom-up anchor subtree size × alias references)* |

  - OTLP HTTP endpoints (`/v1/traces`, `/v1/logs`, `/v1/metrics`) and gRPC frames enforce a **`32 MiB`** decompressed gzip ceiling (protecting against zip bombs). Gzip payloads are detected both by `Content-Encoding: gzip` and by magic bytes (`0x1f 0x8b`).
- **Protected Prometheus Metrics (`GET /metrics`):**
  - On the main HTTP listener, `GET /metrics` requires the **`viewer` role** whenever `auth.enabled: true` (it is open only when `auth.enabled: false`).
  - To keep Prometheus scrapes completely off public ingress without sharing user credentials, configure a **dedicated internal listener** via `security.metricsAddr` in `aine.yaml`, the `-metrics-addr` CLI flag, or the `AINE_METRICS_ADDR` environment variable (e.g., `:9090`). The dedicated listener exposes only `/metrics` without authentication, intended for cluster-internal scraping behind a Kubernetes `NetworkPolicy`.
- **Externalized Secrets (`${ENV_VAR}` & `*_file`):** `aine.yaml` expands `${ENV_VAR}` placeholders and reads Kubernetes Secret / Vault Agent mounted files via `security.jwtSecretFile`, `scrape.postgres[].passwordFile`, `scrape.rabbitmq[].passwordFile`, and `scrape.kubernetes[].tokenFile`.

### External URL Sanitization & Outbound SSRF Defense

- **Catalog External URL Validation (Backend + Frontend):**
  - On Kubernetes manifest, Docker Compose / Docker scraper label, and Backstage `catalog-info.yaml` ingest (`backend/internal/ingest/k8s.go`, `ownership.go`), `sanitizeExternalURL` validates `RepoURL`, `RunbookURL`, and `DashboardURL` fields (including `backstage.io/source-location` after stripping `url:` and `metadata.links[]`), rejecting non-`http`/`https` schemes (e.g., `javascript:`, `data:`), protocol-relative `//...` strings, ASCII control characters, and empty hostnames.
  - In the Web UI (`web/src/domain/url.ts`), `safeExternalUrl` enforces strictly `http:` / `https:` with a non-empty hostname, no control characters, and no protocol-relative `//...` before rendering links in `InspectorPanel`, `ServiceDrilldown`, and `TelemetryDrawer`. All external links render with `target="_blank" rel="noopener noreferrer"`.
- **SSRF-Hardened Outbound Webhooks (`backend/internal/notify/webhook.go`):**
  - Uses the shared `internal/netguard` **`SafeDialer`** and **`NewHTTPClient`** (detailed below under *Manual Infrastructure Connections (`+ Connect`) & SSRF Protection*) so webhooks, config-loaded scrapers, `mcp.HTTPSource`, and `+ Connect` scrapers share the exact same IP policy and DNS-rebinding defense.
  - **`webhook.DispatchAsync`** dispatches notifications through a **bounded concurrency queue** to prevent unbounded goroutine fan-out during event bursts.
  - Validates that every webhook URL uses strictly `http` or `https` with a non-empty host, disables ambient proxies (`Proxy: nil`), validates every resolved IP, and dials the validated literal IP directly.
  - Limits HTTP redirects to **3 hops**, re-validates scheme and host on every hop, and **blocks `https` → `http` downgrade redirects**.
  - `netguard.Policy` splits **`AllowLoopback`** and **`AllowCGNAT`** from **`AllowPrivateNetworks`**, keeping loopback, RFC1918/ULA private ranges, and CGNAT (`100.64.0.0/10`) blocked **by default**. For internal webhook targets (such as self-hosted Mattermost or Alertmanager), operators can explicitly opt in with `notifications.allowPrivateWebhooks: true` in `aine.yaml` — all unconditionally blocked ranges (including cloud metadata and link-local) remain rejected.
  - **Redacted dispatch errors:** `sanitizeDispatchError` unwraps nested `*url.Error` wrappers, strips webhook URLs, paths, queries, and embedded credentials, and scrubs any residual `http(s)://` URLs via regex before returning HTTP errors, logging warnings, or writing `drift_digest_runs.error_summary` (so bot tokens and secret webhook paths never leak).
  - **Per-platform formatting & escaping:**
    - **Slack:** Escapes `&`, `<`, and `>` in titles/summaries, strips backticks from code-span metadata (`workspaceId`, `actor`), and encodes `&` as `&amp;` in validated Release Diff links.
    - **MS Teams:** Escapes HTML/Markdown characters (`&`, `<`, `>`, `[`, `]`, `(`, `)`, `` ` ``, `*`, `_`, `!`, `\`) and renders validated links as a structured `OpenUri` entry under `potentialAction`.
    - **Telegram (`MarkdownV2`):** Strips CR/LF/control characters on single-line metadata, truncates UTF-8-safely at rune boundaries to **`<= 4000` UTF-16 code units** *before* escaping, and applies separate escaping rules for plain text, inline code spans, and link URLs.
    - **Generic JSON:** Normalizes `title`, `workspaceId`, and `actor` to single-line printable text and validates `link` strictly (`http:` / `https:` only, no userinfo, whitespace, or control chars).
  - **Optional coarse workspace scoping:** Both `notifications.webhooks[].workspaces` and `notifications.digest.workspaces` accept an optional case-insensitive workspace ID allowlist (empty = all workspaces).

### Weekly Architecture Drift Digest & In-UI Change Feed

All In Eye includes an optional, opt-in weekly summary of structural and heuristic topology changes (`notifications.digest.enabled: false` by default) paired with a read-only workspace Change Feed (`GET /api/drift/feed`) and preview modal (`GET /api/drift/digest/preview`).

| Control | Implementation Details |
| :--- | :--- |
| **Strict `publicBaseUrl` Validation** | `domain.ValidatePublicBaseURL` (enforced at config load and link generation) accepts only empty or clean `http://` / `https://` base URLs. Rejects non-`http(s)` schemes, opaque URLs, userinfo (`user:pass@`), ASCII control chars, whitespace, backslashes (`\`), query strings or fragments (including empty trailing `?` or `#`), and path segments containing `..` or `//`. Deep links are **never** derived from untrusted HTTP `Host` or `X-Forwarded-Host` headers. |
| **Allowlist-Only Payload & Scrubbing** | Digests include **only** structural diff counts, heuristic finding deltas, and validated labels — explicitly excluding `Service.Catalog`, `FactsJSON`, `ScrapeTarget` configs, `AuditEvent` records, email addresses, and raw telemetry payloads. `scrubDigestText` strips control characters and redacts URL credentials, query secrets (`token`, `key`, `api_key`, `secret`, `password`, `sig`, etc.), and `Bearer` tokens across `Title`, `Summary`, `WorkspaceName`, and findings. Manual dispatches emit a non-email outbound `Actor` label (falling back to `"manual-admin"` when a local-auth principal's display name or subject contains `@`). |
| **HA Idempotency & Persistence (`drift_digest_runs`)** | Scheduled runs record an execution row in `drift_digest_runs` (SQLite & PostgreSQL) protected by a **partial unique index** `idx_drift_digest_runs_sched_win` on `(workspace_id, schedule_window) WHERE schedule_window IS NOT NULL`, guaranteeing at most **one** scheduled dispatch per workspace per ISO week (`YYYY-Www`) across HA replicas. PostgreSQL enables RLS with both **`USING` and `WITH CHECK`** on `workspace_isolation`. Deleting a workspace removes its `drift_digest_runs` rows, and `ApplyRetention` prunes expired rows with an **8-day minimum retention floor** so the active ISO week's idempotency record is never purged prematurely. |
| **RBAC, CSRF & Abuse Controls** | `GET /api/drift/feed` and `GET /api/drift/digest/preview` require **`viewer`**. `POST /api/drift/digest/send` requires **`admin`**, passes standard **CSRF** validation for session-cookie requests, enforces a **`16 KiB`** body limit (`413`), guards against concurrent sends via single-flight tracking (`409 Conflict`), enforces a **`60s` per-workspace cooldown** (`429 Too Many Requests` with `Retry-After`), and records **`drift.digest.send`** in `audit_events`. |
| **Read-Only `-playground` Guarantees** | In `-playground` mode, the digest scheduler never starts (`Enabled` forced `false`), `SetNotifier` is a no-op, `POST /api/drift/digest/send` returns **`403 Forbidden`**, and `GET /api/drift/feed` / `GET /api/drift/digest/preview` remain strictly side-effect-free with `webhookCount: 0` and zero webhook config leakage. |
| **Frontend Deep-Link Safety** | URL query parameters `workspace`, `diffFrom`, and `diffTo` are validated in `web/src/domain/deeplink.ts` against the strict allowlist regex `^[a-zA-Z0-9._:@/-]{1,128}$`. Missing or expired snapshot deep links exit diff mode cleanly and display a static toast (`"Requested snapshot is no longer available"`). All UI views render strictly via React escaping with **zero `dangerouslySetInnerHTML`** usage. |

### Manual Infrastructure Connections (`+ Connect`) & SSRF Protection

Administrators can attach read-only **PostgreSQL**, **Kafka**, **RabbitMQ**, and **Redis** metadata sources from the UI (`Sources ▾ → + Connect Infrastructure` or `⌘K`) or via `/api/connect/*`. Because these endpoints accept user-supplied hostnames and URLs, every connection passes through a strict defense-in-depth pipeline shared with outbound webhooks via **`backend/internal/netguard`**.

```mermaid
flowchart LR
    Admin["Admin User<br/>(/api/connect/* · 32 KiB Cap)"] --> Gate["Kill Switch & RBAC<br/>(admin Role · connect.enabled)"]
    Gate --> Parse["Protocol & Input Validation<br/>(Schemes · Control Chars · Schemas)"]
    Parse --> Seal["SecretBox (AES-256-GCM)<br/>enc:v1: + AEAD AAD Binding"]
    Parse --> Dial["internal/netguard SafeDialer<br/>(TCP Only · Literal-IP Dial · Proxy: nil)"]
    Dial --> Check{"IP Policy Check<br/>(Unmap IPv4-in-IPv6)"}
    Check -->|"Always-Blocked Range"| Deny["Blocked (ErrSSRFBlocked)<br/>Audit Recorded"]
    Check -->|"Private / Loopback / CGNAT"| Opt{"allowPrivateNetworks<br/>or allowedCidrs?"}
    Opt -->|"No (Default)"| Deny
    Opt -->|"Yes"| Target["Read-Only Metadata Probe<br/>(≤ 3s Default · 5s Cap)"]
    Check -->|"Public Unicast"| Target
```

#### Shared `internal/netguard` Dialer & HTTP Client

Both `+ Connect` scrapers (`PostgreSQL`, `Kafka`, `RabbitMQ`, `Redis`), config-loaded scrapers (`Docker`, `Kafka`, `PostgreSQL`, `RabbitMQ`), `mcp.HTTPSource` (with a **`16 MiB`** `io.LimitReader` response cap), and outbound webhooks (`internal/notify/webhook.go`) dial through `netguard.SafeDialer` and `netguard.NewHTTPClient` (with `io.LimitReader` response caps on HTTP reads):

- **DNS-rebinding (TOCTOU) defense:** Resolves DNS once inside `DialContext`, validates **every** returned IP address, and connects directly to the first validated **literal IP** rather than re-resolving the hostname during `net.Dial`.
- **TCP-only & scheme hygiene:** Allows only `tcp`, `tcp4`, and `tcp6` networks on ports `1`–`65535`. Rejects control characters, Unix socket paths (`/`), non-HTTP/HTTPS URL schemes (`unix`, `file`, `gopher`, `ftp`), and IPv6 zone-qualified literals (such as `fe80::1%eth0`).
- **No ambient proxy bypass:** `http.Transport.Proxy` is explicitly set to `nil` so `HTTP_PROXY` / `HTTPS_PROXY` environment variables cannot route requests around IP validation.
- **Strict redirect handling:** `+ Connect` RabbitMQ HTTP probes set **`MaxRedirects: 0`** (no redirects followed). Outbound webhooks allow up to **`3` redirects**, re-validate every hop's scheme/host, and block **`https` → `http` downgrade redirects**.

#### IP Policy Matrix

Every address is unmapped (`ip.Unmap().WithZone("")`) before evaluation so IPv4-mapped IPv6 literals cannot bypass IPv4 rules.

| Category | Ranges / Examples | Policy |
| :--- | :--- | :--- |
| **Invalid, Unspecified, Local & Broadcast** | Invalid IPs, unspecified (`0.0.0.0`, `::`), `0.0.0.0/8`, `255.255.255.255/32` | **Unconditionally blocked** *(even if `allowPrivateNetworks: true` or in `allowedCidrs`)* |
| **Multicast & Link-Local** | Multicast, link-local unicast/multicast including `169.254.0.0/16` (`169.254.169.254`) and `fe80::/10` | **Unconditionally blocked** |
| **Cloud Metadata & Platform Endpoints** | AWS IPv6 IMDS (`fd00:ec2::254/128`), Alibaba Cloud IMDS (`100.100.100.200/32`), Azure WireServer (`168.63.129.16/32`) | **Unconditionally blocked** |
| **Reserved / Benchmarking** | Benchmarking (`198.18.0.0/15`), Class E reserved (`240.0.0.0/4`) | **Unconditionally blocked** |
| **IPv6 Transition & Embedded Ranges** | NAT64 (`64:ff9b::/96`, `64:ff9b:1::/48`), IPv4-translated (`::ffff:0:0:0/96`), IPv4-compatible (`::/96`, excluding `::1`), 6to4 (`2002::/16`), Teredo (`2001::/32`), and IPv6 zone-qualified literals | **Unconditionally blocked** |
| **Loopback** | `127.0.0.0/8`, `::1` | **Default-deny**; controlled separately via `netguard.Policy.AllowLoopback` (or matched by `connect.allowedCidrs`) |
| **Private (RFC1918 / ULA)** | RFC1918 & IPv6 ULA (`ip.IsPrivate()`) | **Default-deny**; controlled via `netguard.Policy.AllowPrivateNetworks` (or matched by `connect.allowedCidrs`) |
| **CGNAT** | `100.64.0.0/10` | **Default-deny**; controlled separately via `netguard.Policy.AllowCGNAT` (or matched by `connect.allowedCidrs`) |

#### RBAC, Kill Switch, Limits & Audit Logging

- **Admin-only access:** All `/api/connect/*` routes (`GET /api/connect/targets`, `POST /api/connect/probe`, `POST /api/connect/targets`, `POST /api/connect/targets/{id}/sync`, `DELETE /api/connect/targets/{id}`) and `POST /api/scrape/run` require the **`admin` role**.
- **Kill switch:** Setting `connect.enabled: false` (or `AINE_CONNECT_ENABLED=false`) returns **`403 Forbidden`** on probe, attach, sync, and delete endpoints and disables background syncing of saved targets.
- **Request & workspace bounds:** Request bodies are capped at **`32 KiB`**, probe timeouts default to **`3s`** (hard-capped at **`5s`** server-side), and workspaces default to **`25` connected targets** (`connect.maxTargetsPerWorkspace`).
- **SSRF responses:** `POST /api/connect/probe` returns `200` with `ok: false, blockedBySSRF: true` and a scrubbed error message; `POST /api/connect/targets` returns **`403 Forbidden`** and records `connect.attach.blocked`. If DNS is temporarily unavailable during attach, the target may be saved, and `SafeDialer` enforces the full IP policy on every subsequent dial.
- **Error scrubbing & audit sanitization:** Stored and returned errors redact literal, query-escaped, and path-escaped passwords and pass through `ScrubPII`. Encrypted credential fields (`secretEnc`) are never returned by the API, and non-admins querying scraper status see only a generic sync error indicator. Audit records strip any embedded `user:pass@` prefix and control characters before logging `connect.probe`, `connect.attach`, `connect.attach.blocked`, `connect.sync`, and `connect.delete`.

#### At-Rest Credential Encryption (`SecretBox`)

Target passwords are encrypted using **AES-256-GCM** (`backend/internal/netguard/secretbox.go`) before persistence in `scrape_targets`:

- **Ciphertext format & row binding:** Encrypted values use the `enc:v1:<base64(nonce || ciphertext)>` prefix with AEAD additional authenticated data (AAD) bound to **`workspace_id\x00target_id\x00kind`**, preventing ciphertext relocation across targets, kinds, or workspaces.
- **Key formats:** `connect.encryptionKey` (env `AINE_CONNECT_ENCRYPTION_KEY`) or `connect.encryptionKeyFile` accepts a 32-byte key in hex (64 characters) or base64 (`Std`, `RawStd`, `URL`, `RawURL`) directly. Passphrase keys are derived via **PBKDF2-HMAC-SHA256** (`100,000` iterations with a domain salt); a 32-byte random key is recommended for production.
- **Fail-closed randomness:** Token and ID generation (`generateRandomHex`) fails closed on `crypto/rand` errors with **no timestamp fallback**.
- **Fail-closed when auth is enabled:** If `auth.enabled: true` and no encryption key is configured, the server logs an error and **disables `+ Connect` automatically** unless the operator explicitly sets `connect.allowPlaintextSecrets: true` (env `AINE_CONNECT_ALLOW_PLAINTEXT_SECRETS=true`).
- **Local dev fallback:** When `auth.enabled: false` and no encryption key is set, the server logs a warning and stores passwords with a `plain:` prefix.

#### Read-Only Protocol Safety

- **Redis (`scrape_redis.go`):** Uses pure-stdlib RESP2 with read-only **`PING`** and **`INFO keyspace`** (never `KEYS *`), optional `AUTH` and TLS 1.2+, an **`8 KiB`** single-line cap, and a **`1 MiB`** bulk reply cap.
- **Kafka (`scrape_kafka.go`):** Uses pure-stdlib `MetadataRequest` v1 with bounded response parsing (**`16 MiB`** frame cap and **`50,000`** max broker/topic/partition count checks) and optional `excludeInternal`.
- **PostgreSQL (`connect.go`, `scrape_postgres.go`):** Rejects `\x00`, `\r`, and `\n` control characters in `database`, `username`, and `schemas`; enforces `^[a-zA-Z_][a-zA-Z0-9_$]*$` on schema identifiers; allowlists `sslMode` (`disable`, `prefer`, `require`, `verify-ca`, `verify-full`); and uses TLS 1.2+ with SCRAM-SHA-256 server-signature verification.
- **RabbitMQ (`connect.go`, `scrape_rabbitmq.go`):** Cleans URL paths via `path.Clean`, rejects credentials embedded inside `managementUrl`, rejects `.` / `..` vhost segments, follows zero redirects on `+ Connect`, and caps JSON responses at **`4 MiB`**.

#### PostgreSQL Persistence & RLS Note

Manual target definitions are stored in the `scrape_targets` table and scoped by `workspace_id` at the application layer on every query. In PostgreSQL migrations, `scrape_targets` also enables Row-Level Security with the `workspace_isolation` policy (`COALESCE(current_setting('app.workspace_id', true), '') = '' OR workspace_id = current_setting('app.workspace_id', true)`), matching the other workspace-scoped tables. Per-transaction `SET LOCAL app.workspace_id` enforcement is part of **Self-Hosted Enterprise**.

### Client-Side Browser Dropzone

When opened in Dropzone mode (`?dropzone=1`, `?mode=dropzone`, `Sources ▾ → Local Browser Dropzone (0 bytes)`, or `Local Dropzone (Private)` on the empty onboarding screen), Docker Compose and Kubernetes YAML manifests are parsed **100% locally in the browser** with **zero server uploads**:

- **Worker Isolation & Zero Network Activity:** Parsing and structural analysis run inside an isolated module Web Worker (`web/src/dropzone/dropzoneWorker.ts`) that performs no `fetch`, `XMLHttpRequest`, or `WebSocket` calls. While Dropzone mode is active, `web/src/App.tsx` skips all backend API requests and pauses live refresh polling.
- **Hard Timeout & Kill Switch (`web/src/dropzone/runDropzoneWorker.ts`):** Every parse runs with a hard **`2,000 ms`** timeout that calls `worker.terminate()` (and terminates immediately on completion, error, or abort). Organizations can disable Dropzone access via `?dropzone=0` / `?dropzone=false` (fail-closed even when duplicate `?dropzone=1` query parameters are supplied) or by setting `window.__AINE_DROPZONE_DISABLED__ = true`.
- **Client-Side YAML Parsing Guards (`web/src/dropzone/parseClientYaml.ts`):** Enforces limits aligned with the backend AST guard before extracting topology fields:
  - **File intake:** Strict `.yml` / `.yaml` extension check; **`2 MiB`** per-file and combined payload limit (checked via `File.size` before reading into memory and re-checked by UTF-8 byte length inside the worker).
  - **Pre-parse & document caps:** Pre-parse `---` document-marker cap (`400` markers) to reject pathological streams early; **`1`** Docker Compose document and **`200`** cumulative Kubernetes documents.
  - **AST & alias limits:** **`32`** max nesting depth, **`25,000`** cumulative AST nodes, **`32`** cumulative aliases, and **`50,000`** estimated expanded nodes.
  - **Safe keys & anchors:** `O(N)` duplicate-key detection per mapping; cyclic node references, unresolved aliases, and nested aliases inside anchored subtrees are rejected. Flat anchors are supported for `O(1)` lookup while YAML `<<` merge keys are disabled (`merge: false`). `__proto__`, `constructor`, and `prototype` keys are filtered out.
- **Bounded Cycle Detection (`heuristics.go` & `clientHeuristics.ts`):** Both the Go backend (`backend/internal/domain/heuristics.go`) and the browser client (`web/src/domain/clientHeuristics.ts`) cap distributed cycle detection DFS at **`50,000` visits**, **`200` cycle findings**, and apply **`usedEdges` edge deduplication** to prevent combinatorial blow-ups on dense topologies.
- **External Catalog URL Validation:** `aine.dev/repo` (with fallback to `backstage.io/source-location`), `aine.dev/runbook`, and `aine.dev/dashboard` annotations are validated via `safeExternalUrl()` (`http:` / `https:` only, non-empty hostname, no control characters, no protocol-relative `//...`) and rendered with `rel="noopener noreferrer"`.
- **Export Hardening:**
  - **SVG / PNG (`web/src/export/svgSanitize.ts`):** `sanitizeSvgElement()` strips `<script>`, `<foreignObject>`, `<iframe>`, `<object>`, `<embed>`, `<link>`, `<meta>`, `<base>`, `<style>`, SMIL animation elements (`<animate>`, `<animateTransform>`, `<animateMotion>`, `<set>`), and `<feImage>`. It also removes `on*` event attributes, unsafe `style` values (`\`, `/*`, `@import`, `behavior:`, `-moz-binding:`, `javascript:`, `expression(`, non-fragment `url(...)`), validates `url(...)` references on **`fill`**, **`stroke`**, **`filter`**, **`clip-path`**, **`mask`**, and **`marker-*`** attributes, and removes unsafe `href` attributes under any namespace prefix and external `http:`/`https:` references on `<use>` and `<image>` (allowing empty or internal `#fragment` refs only).
  - **Mermaid (`web/src/domain/mermaid.ts`):** `exportToMermaid()` normalizes node/subgraph IDs, strips CR/LF and ASCII control characters, neutralizes Mermaid directives (`%%` → `% %`), escapes delimiters and HTML/special characters (`#`, `;`, `"`, `'`, `<`, `>`, `[`, `]`, `(`, `)`, `|`, `` ` ``), and caps label length at `120` characters.

### Read-Only Live Playground Mode (`-playground`)

Enable the isolated, read-only public showcase mode via the `-playground` CLI flag, environment variable `AINE_PLAYGROUND=1` (or `true`), or `playground: true` in `aine.yaml`. On startup, AINE seeds 4 embedded showcase workspaces (`ecommerce-outbox`, `fintech-k8s`, `monolith-migration`, `ai-streaming`) and warms their in-memory telemetry ring buffers.

- **Ephemeral database default:** When neither `-db`, `AINE_DB`, nor `ATLAS_DB` is set, `-playground` automatically uses SQLite `:memory:`.

> [!WARNING]
> The published `Dockerfile` sets `ENV AINE_DB="/data/aine.db"`. When running the container image in playground mode, you **must** explicitly pass `-e AINE_DB=:memory:` (otherwise the server logs a warning and opens the persistent path on disk instead of an ephemeral database).

- **Server-side read-only guardrail (`rejectPlaygroundRequest`):** Evaluated on **both** the raw request path (`r.URL.Path`) and the normalized path (`path.Clean("/" + r.URL.Path)`) to prevent path-traversal bypasses:
  - Rejects any non-`GET` / `HEAD` / `OPTIONS` method targeting `/api`, `/api/*`, `/v1`, or `/v1/*` with **`403 Forbidden`**.
  - Blocks sensitive read endpoints with **`403 Forbidden`**: `/metrics`, `/metrics/*`, `/scim`, `/scim/*`, `/api/tokens`, `/api/tokens/*`, `/api/audit`, `/api/audit/*`, `/api/connect`, `/api/connect/*`, `/api/scrape`, `/api/scrape/*`, `/api/users`, `/api/users/*`, `/api/sessions`, `/api/sessions/*`, `/api/invites`, `/api/invites/*`, `/api/auth/setup`, `/api/auth/login`, `/api/auth/logout`, `/api/auth/invites`, `/api/auth/invites/*`, and `/api/drafts/{id}/presence` / `/api/drafts/{id}/lock`.
- **Zero-outbound & reduced surface:** Forcibly disables `+ Connect` (`/api/connect/*` and background syncing), pull scrapers, notification webhooks, TTL retention jobs, startup Compose/demo seeding, the `OTLP/gRPC` listener (`:4317`), and the dedicated Prometheus `/metrics` listener.
- **Default per-IP rate limiting:** When `security.rateLimitRps` is unset (`<= 0`), playground mode applies a default API token bucket of **`15 RPS` / `40 burst`**. When running behind a reverse proxy or ingress controller, configure `auth.trustedProxyCidrs` so `clientIP()` resolves visitors right-to-left from `X-Forwarded-For` instead of placing all visitors in one shared bucket (honored even when `auth.enabled: false`).
- **Hardened Compose deployment:** [`deploy/playground/docker-compose.playground.yml`](../deploy/playground/docker-compose.playground.yml) runs the container with `read_only: true`, `tmpfs: [/tmp]`, `cap_drop: [ALL]`, `no-new-privileges:true`, `pids_limit: 128`, CPU limit `"1.0"`, memory limit `512M`, `AINE_PLAYGROUND=1`, and `AINE_DB=:memory:`.

#### Static Export Mode (`-export-static-playground`) & GitHub Pages / CDN Hosting

For public showcases that require zero server infrastructure, AINE supports exporting the exact same read-only playground into a **100% static HTML/JS/JSON/SVG bundle** suitable for GitHub Pages or any static CDN:

- **Build-time static export:** Running `aine -export-static-playground <dir>` seeds an ephemeral in-memory store with `SetPlaygroundMode(true)` and writes deterministic, pre-redacted showcase payloads (`index.json`, `workspaces/<id>.json`, and light/dark `embed/<id>-*.svg` assets) — never opening a persistent database or network listener.
- **Zero runtime backend:** Pairing that bundle with the static frontend build (`cd web && npm run build:pages`, which sets `__AINE_STATIC_PLAYGROUND__ = true` and routes API reads through `web/src/api/staticPlayground.ts`) serves the entire UI and **Browser Dropzone** (`?dropzone=1`) purely from static files — with zero runtime backend, zero database, zero writable endpoints (mutating or unsupported calls fail client-side with `403` `read_only_playground`), and zero outbound network connections.
- **Automated deployment:** [`.github/workflows/pages.yml`](../.github/workflows/pages.yml) builds `web/dist-pages`, exports `playground-data/` via `-export-static-playground`, adds `.nojekyll`, and publishes the artifact to GitHub Pages.

### CI & Release Supply-Chain Controls

Automated GitHub Actions workflows and Dependabot enforce baseline supply-chain hygiene on every pull request and tagged release:

- **License allowlist (`.github/workflows/ci.yml` → `licenses`):** Checks both frontend production packages (`license-checker-rseidelsohn`) and backend Go modules (`go-licenses/v2`) against an explicit permissive allowlist (`MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC`, `MPL-2.0`, `0BSD`, `Unlicense`, `CC0-1.0`, `Zlib`).
- **OSS boundary & secret hygiene (`.github/workflows/ci.yml` → `hygiene`):** Fails CI if positive `//go:build` or legacy `// +build` `enterprise` tags appear in OSS source, if private key headers appear outside `*_test.go`, or if hardcoded `nat_` tokens (`nat_[0-9a-f]{24,}`) are committed.
- **Automated dependency updates (`.github/dependabot.yml`):** Weekly update PRs configured for `docker` (`/`), `github-actions` (`/`), `gomod` (`/backend`), and `npm` (`/web`).
- **Verified release artifacts (`.github/workflows/release.yml`):**
  - Cross-platform static Go archives (`CGO_ENABLED=0`, `-trimpath`, `-ldflags="-s -w"`) built for `linux`, `darwin`, and `windows` across `amd64` and `arm64`, accompanied by **`SHA256SUMS.txt`**.
  - Multi-arch container images (`linux/amd64`, `linux/arm64`) pushed to `ghcr.io/honestarchitector/aine` with **SBOM** (`sbom: true`) and **provenance attestations** (`provenance: mode=max`).

### PostgreSQL Pull Scraper TLS & SCRAM-SHA-256 Hardening

`backend/internal/ingest/scrape_postgres.go` implements a pure-stdlib PostgreSQL Wire Protocol v3 client supporting `trust`, `cleartext`, `md5`, and **`SCRAM-SHA-256`** authentication (with PBKDF2 iteration bounds of `4096`–`1,000,000` and mandatory **server-signature verification** on `AuthenticationSASLFinal` before proceeding). It **rejects `CleartextPassword` (`authType == 3`) over non-TLS connections** unless `sslMode: disable` is explicitly configured, and logs warnings on `prefer` plaintext downgrades and unverified TLS modes:

| `scrape.postgres[].sslMode` | Behavior | CA / Hostname Verification |
| :--- | :--- | :--- |
| **`disable`** | Plaintext TCP (no `SSLRequest`). | None — use only on isolated loopback/trusted local tunnels. |
| **`prefer`** *(default)* | Attempts `SSLRequest` upgrade to **TLS 1.2+**; falls back to plaintext only if the server replies `N`. | Encrypts if supported; does **not** verify CA or hostname. |
| **`require`** | Requires **TLS 1.2+** via `SSLRequest`; fails if the server refuses TLS. | Encrypts traffic; does **not** verify CA or hostname. |
| **`verify-ca`** | Requires **TLS 1.2+** and verifies the peer certificate chain against `sslRootCert` (or system CA pool). | CA chain verified; hostname **not** verified. |
| **`verify-full`** | Requires **TLS 1.2+**, verifies the CA chain against `sslRootCert` (or system CA pool), **and** verifies the server hostname. | **Recommended for production.** |

---

## 4. OTLP Ingest Limits, Bounded Buffering & Raw-Log Redaction

### Default Off: `telemetry.storeRawLogs: false`

By default, All In Eye operates with **`telemetry.storeRawLogs: false`** (opt-in via `telemetry.storeRawLogs: true` in `aine.yaml` or `AINE_STORE_RAW_LOGS=true|1`).

| Data Element | `storeRawLogs: false` *(Default)* | `storeRawLogs: true` *(Opt-In)* |
| :--- | :--- | :--- |
| **Log bodies** | Replaced with `"[redacted: telemetry.storeRawLogs=false]"` | PII-scrubbed, UTF-8-safely truncated to `2048` runes |
| **Stacktraces** (`exception.stacktrace`, `stacktrace`) | Stripped completely | PII-scrubbed, UTF-8-safely truncated to `2048` runes |
| **Span `ErrorMessage` & identifiers** | On error spans, `ErrorMessage` is replaced with `error.type` / `exception.type` (or `"span error"`) and cleared on non-error spans; `TraceID`, `SpanID`, `Operation`, and `ErrorMessage` are UTF-8-safely truncated to `512` runes (`MaxAttributeValueLen`) | `TraceID`, `SpanID`, `Operation`, and `ErrorMessage` are UTF-8-safely truncated to `512` runes (`MaxAttributeValueLen`) |
| **Span & log attributes** | Filtered through a **strict 29-key architectural allowlist** (`http.method`, `http.request.method`, `http.route`, `http.response.status_code`, `http.status_code`, `url.path`, `db.system`, `db.operation`, `db.operation.name`, `db.collection.name`, `db.sql.table`, `db.name`, `messaging.system`, `messaging.destination`, `messaging.destination.name`, `messaging.operation`, `messaging.operation.name`, `rpc.system`, `rpc.service`, `rpc.method`, `peer.service`, `server.address`, `error`, `error.type`, `exception.type`, `service.name`, `service.namespace`, `k8s.namespace.name`, `log.level`) | PII-scrubbed, capped at `32` attributes per item and `512` runes per value |
| **Error group signatures (from logs)** | Built from `service: error.type` (or severity), never the log body | Built from `service:` + first `96` runes of scrubbed log body |

> [!NOTE]
> Synthetic **`-demo`** telemetry is recorded via `RecordDemoData` so interactive demo traces, logs, and stacktraces remain readable even while `telemetry.storeRawLogs` stays `false` for all live ingested traffic. All size and cardinality caps are still enforced on demo data.

### Bounded Memory & Request-Level Caps

| Layer | Control | Default | Configurable |
| :--- | :--- | :--- | :--- |
| **`RingBuffer`** *(global)* | `MaxWorkspaces` | `256` | Built-in default |
| **`RingBuffer`** *(per workspace)* | `MaxTraces` | `2000` | `telemetry.maxTraces` |
| **`RingBuffer`** *(per trace)* | `MaxSpansPerTrace` | `256` | `telemetry.maxSpansPerTrace` |
| **`RingBuffer`** *(per workspace)* | `MaxLogs` | `5000` | `telemetry.maxLogs` |
| **`RingBuffer`** *(per workspace)* | `MaxErrorGroups` | `1000` | `telemetry.maxErrorGroups` |
| **`RingBuffer`** *(per item)* | `MaxAttributesPerItem` | `32` | Built-in default |
| **`RingBuffer`** *(per value)* | `MaxAttributeValueLen` | `512` runes *(UTF-8-safe)* | Built-in default |
| **`RingBuffer`** *(when `storeRawLogs: true`)* | `MaxLogBodyLen` / `MaxStacktraceLen` | `2048` runes each *(UTF-8-safe)* | Built-in default |
| **OTLP Request Parser** | Max spans / logs per request | `5000` spans · `5000` logs | Built-in default |
| **OTLP Request Parser** | Max resource / scope blocks per request | `512` resource · `1024` scope | Built-in default |
| **OTLP Request Parser** | Max services per batch | `1000` | Built-in default |
| **OTLP Request Parser** | Max attributes parsed per item (protobuf & JSON) | `64` | Built-in default |
| **Topology Resources & Edges** | Max `ownerServices` per resource / operations per edge | `64` owners · `32` operations | Built-in default |
| **HTTP / gRPC Framing** | Max compressed body / decompressed gzip | `10 MiB` / `32 MiB` | Built-in default |
| **`BatchAggregator`** | `MaxWorkspaces` | `256` | Built-in default |
| **`BatchAggregator`** | `FlushInterval` / `MaxPending` | `3s` / `500` batches | `otlp.flushInterval` / `otlp.maxPending` |
| **`BatchAggregator`** | `FlushWorkers` | `1` (hard cap: `4`) | Built-in default |
| **`BatchAggregator`** | `MaxBufferedEntities` *(per workspace)* | `10000` | Built-in default |

---

## 5. Privacy & Automatic PII Scrubbing

Before normalized HTTP routes, Redis cache keys, RPC operation labels, trace spans, or log records enter memory or storage, `backend/internal/ingest/normalize.go` and `backend/internal/ingest/otlp_telemetry.go` run header dropping, URL/SQL sanitization, `ScrubPII`, and cardinality collapsing:

### Always-Dropped Sensitive Attributes

The following attributes are discarded unconditionally during OTLP span and log sanitization:
- `http.request.header.authorization`
- `http.request.header.cookie`
- `http.response.header.set-cookie`
- `url.query`

Query strings (`?...`) are also stripped from `url.full` / `http.url` (`StripURLQuery`) and from HTTP routes before normalization, and SQL literals are masked via `SanitizeSQLStatement` (single-quoted string literals — including both SQL-standard `''` and MySQL-style `\'` escaped quotes — become `'?'`, numeric comparisons become `?`, and numeric tokens inside `IN (...)` / `VALUES (...)` become `?`).

In addition to span/log attributes and bodies, `ScrubPII` is applied to OTLP topology identifiers in `backend/internal/ingest/otlp.go` before they enter the graph: messaging destinations (`messaging.destination.name` / `messaging.destination`), database table/collection names (`db.collection.name`, `db.sql.table`, extracted SQL table, `db.name`), peer service names (`peer.service`, `server.address`, `net.peer.name`, `network.peer.address`), and RPC operation labels.

### `ScrubPII` Redaction Matrix

| Sensitive / High-Cardinality Pattern | Replaced With (`ScrubPII`) | Route Segment / Redis Label |
| :--- | :--- | :--- |
| PEM private key blocks (`-----BEGIN ... PRIVATE KEY-----`) | `<private_key>` | `:redacted` / `*` |
| DSN credentials & URL userinfo (`scheme://user:pass@host`) | `user:<redacted>@` / redacted userinfo | `:redacted` / `*` |
| JSON Web Tokens (`eyJ...`) | `<jwt>` | `:redacted` / `*` |
| `Bearer` / `Basic` Authorization headers & inline `authorization:` / `cookie:` / `set-cookie:` headers | `<redacted>` | `:redacted` / `*` |
| API keys & tokens (`sk_live_`, `sk_test_`, `pk_live_`, `sk-proj-`, `sk-ant-`, `AIza...`, `ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `glpat-`, `xox[baprs]-`, `xapp-`, `SG....`, `AKIA...`, `nat_...`) | `<redacted>` | `:redacted` / `*` |
| Key-value secrets (`password`, `passwd`, `pwd`, `api_key`, `access_token`, `refresh_token`, `client_secret`, `secret`, `token=`) | `<key>=<redacted>` | `:redacted` / `*` |
| Email addresses (`alice@company.com`) | `<email>` | `:email` / `*` |
| Payment card PANs (IIN prefix + Luhn validated, 13–19 digits) | `<pan>` | `:redacted` / `*` |
| International `+` phones & non-`+` Russian mobile phones (`7`/`8` + `9XX...`) | `<phone>` | `:phone` / `*` |
| Russian SNILS (`NNN-NNN-NNN NN`) | `<snils>` | `:redacted` / `*` |
| Context-prefixed Russian INN (localized or `inn` label + 10/12 digits) | `<inn>` | `:redacted` / `*` |
| IPv4 and validated IPv6 addresses (`netip.ParseAddr`) | `<ip>` | `:redacted` / `*` |
| UUIDs, numeric path IDs, 16+ char hex hashes | *(path/key normalization)* | `:id` / `*` |

> [!WARNING]
> **Defense-in-Depth Disclaimer:** Regex-based scrubbing is **best-effort defense-in-depth, not a certified DLP engine**. If your workloads emit regulated data in free-form attributes or logs (for example, unprefixed national IDs, custom proprietary tokens, or sensitive names/addresses), apply upstream redaction and filtering in your **OpenTelemetry Collector** before forwarding telemetry to All In Eye.

---

## 6. Append-Only Audit Log

State-changing and administrative actions are recorded in the `audit_events` table with `timestamp`, `workspaceId`, `actor`, `role`, `authMethod`, `action`, `target`, `status`, `requestId`, and `remoteIp`:

- **36 Audited Action Strings:** `workspace.create`, `workspace.delete`, `topology.reset`, `token.create`, `token.revoke`, `auth.setup`, `auth.login`, `auth.login.failed`, `auth.logout`, `user.update`, `user.disable`, `user.delete`, `user.invite.create`, `user.invite.accept`, `user.invite.revoke`, `draft.save`, `draft.delete`, `draft.status`, `draft.comment`, `draft.restore_version`, `draft.share`, `draft.revoke_share`, `draft.lock.takeover`, `draft.lock.force_release`, `flow.save`, `flow.delete`, `snapshot.delete`, `service.owner.update`, `ingest.codeowners`, `ingest.catalog`, `connect.probe`, `connect.attach`, `connect.attach.blocked`, `connect.sync`, `connect.delete`, `drift.digest.send`.
- **Immutability Note:** `audit_events` is **append-only in application logic** (pruned only via configured `retention.auditTtl`), not hardware-backed WORM storage. For strict WORM immutability, apply database-level `REVOKE UPDATE, DELETE ON audit_events FROM <app_role>` or stream audit records to an external SIEM.
- **Query Endpoint (`admin` role):**
  ```bash
  curl -sf "http://localhost:8080/api/audit?workspace=default&action=token.create&limit=200" \
    -H "Authorization: Bearer $AINE_ADMIN_TOKEN"
  ```

---

## 7. High Availability, Observability & Data Retention

- **High-Throughput OTLP Ingestion:** Supports `OTLP/HTTP` (JSON, `application/x-protobuf`, `gzip`) on `:8080/v1/traces`, `OTLP/HTTP` JSON/gzip on `:8080/v1/logs` and `:8080/v1/metrics`, and `OTLP/gRPC` (optional TLS 1.2+ or `h2c` for local/mesh deployments, fail-closed when `authFn == nil`) on `:4317`, buffered through a bounded `BatchAggregator` (default `3s` flush interval, `1` worker up to `4` max, `10000` entities/workspace + guaranteed flush on `SIGTERM`/`SIGINT`).
- **Scraper Execution Safety (`ScrapeManager`):** Guards against overlapping scrape runs, enforces per-scraper timeouts across the full `ApplyBatch` persistence step, and redacts URL userinfo in `LastError`.
- **Multi-Replica PostgreSQL HA:** Run `replicas: 2+` with `PodDisruptionBudget` (`minAvailable: 1`). Pull scrapers and TTL retention jobs coordinate via PostgreSQL `pg_try_advisory_lock` so **only one leader replica** executes background tasks.
- **Health Probes & Prometheus Metrics:**
  - `GET /healthz` — Liveness probe.
  - `GET /readyz` — Readiness probe verifying `db.Ping` and reporting `dbSchemaVersion`.
  - `GET /metrics` — Prometheus exposition format (`atlas_uptime_seconds`, `atlas_http_requests_total`, `atlas_http_errors_total`, `atlas_rate_limited_total`, `atlas_otlp_batches_total`, `atlas_otlp_errors_total`, `atlas_audit_events_total`, `atlas_topology_services`, `atlas_topology_edges`). Protected by `viewer` role when `auth.enabled: true`, or served on a dedicated internal listener (`-metrics-addr` / `AINE_METRICS_ADDR` / `security.metricsAddr`).
- **Structured Logs & Credential Redaction:** `log/slog` (`AINE_LOG_FORMAT=json`, `AINE_LOG_LEVEL=info|debug|warn|error`) correlates logs with `X-Request-ID` and automatically masks PostgreSQL DSN passwords (`postgres://***:***@host/db`) before logging.
- **Automated TTL Retention:** Configure `retention:` (`nodeTtl`, `snapshotTtl`, `auditTtl`, `cleanupPeriod`) to purge stale entities automatically and enforce data minimization policies.

---

## 8. Production Hardening Checklist

| Area | Threat / Risk | Recommended Action |
| :--- | :--- | :--- |
| **Authentication** | Open unauthenticated access in shared environments | Keep Helm `auth.enabled: true` (default) and store `aine.yaml` in a Kubernetes `Secret` (`existingSecret` supported). Configure Local Auth (small teams), Proxy SSO, or HS256 JWT (`>= 32`-byte secret, `exp` required; set `jwtIssuer` and `jwtAudience`). Heed startup warnings on non-loopback unauthenticated binds. |
| **Proxy Spoofing** | Untrusted client forging `X-Auth-Role: admin` or bypassing rate limits | Set `auth.trustedProxyCidrs` to your exact ingress/proxy CIDR range (server refuses to start without it when `trustedProxyHeaders: true`; also honored for `clientIP()` when `auth.enabled: false`). |
| **Metrics Exposure** | Operational counters exposed on public ingress | Use `security.metricsAddr` / `-metrics-addr` / `AINE_METRICS_ADDR` (e.g., `:9090`) behind a Kubernetes `NetworkPolicy`, or scrape with a `viewer` token. |
| **Token Leakage** | Long-lived plaintext CI tokens committed to Git | Mint hashed DB tokens via `POST /api/tokens` with `ttlHours` and workspace scoping. |
| **Raw Telemetry Exposure** | Sensitive strings inside free-form logs/stacktraces | Keep `telemetry.storeRawLogs: false` (default) and apply upstream OpenTelemetry Collector redaction for regulated fields. |
| **Database Credentials & Transport** | Plaintext passwords or unverified TLS on pull scrapers | Use Kubernetes Secrets (`AINE_DB`), `*_file` secret mounts (`jwtSecretFile`, `passwordFile`), and set `scrape.postgres[].sslMode: verify-full` with `sslRootCert`. Non-TLS `CleartextPassword` (`authType == 3`) is rejected unless `sslMode: disable` is explicitly set. |
| **YAML Bombs & Ingest Floods** | Billion-laughs YAML, OTLP flood, or zip-bomb starving API | Compose/K8s endpoints enforce a `2 MiB` cap and AST guard (`yaml_guard.go`); configure both `rateLimitRps` and `otlpRateLimitRps` (HTTP `/v1/*` and gRPC `:4317`). |
| **SSRF via Webhooks & Scrapers** | Misconfigured webhook, scraper, or MCP HTTP URL targeting cloud metadata or internal hosts | Shared `internal/netguard` dialer enforces split `AllowLoopback`/`AllowCGNAT`/`AllowPrivateNetworks` policies (default-deny), blocks link-local/metadata/reserved/transition IPs unconditionally, defends against DNS rebinding, disables proxies, and blocks `https` → `http` redirects. `webhook.DispatchAsync` uses a bounded concurrency queue, and `mcp.HTTPSource` enforces a `16 MiB` response cap. Keep `notifications.allowPrivateWebhooks: false` unless explicitly required. |
| **`+ Connect` SSRF & Credentials** | Abusing manual connection probes or exposing stored target passwords | Configure a 32-byte random `connect.encryptionKey` (or `encryptionKeyFile`) for AES-256-GCM at-rest encryption, keep `connect.allowPrivateNetworks: false` and use narrow `connect.allowedCidrs`, or set `connect.enabled: false` to disable `/api/connect/*` entirely. |
| **Container & Cluster Isolation** | Compromised pod pivoting inside Kubernetes or stale images | Keep Helm `networkPolicy.enabled: true` (configure `egressAllowCIDRs`), `serviceAccount.automountServiceAccountToken: false`, `serviceAccount.rbacReadCluster: false`, and pin `@sha256` digests in CI/release builds (Helm supports `image.digest`). |
| **Clickjacking / CSRF** | Unauthorized iframe embedding or cross-origin calls | Keep `corsAllowedOrigins` and `embedAllowedOrigins` restricted to explicit internal hostnames. |
| **Audit Immutability** | Privileged DB user altering `audit_events` | Apply `REVOKE UPDATE, DELETE` on `audit_events` for the app role or export audit records to an external SIEM. |
| **Data Minimization** | Unbounded growth of stale nodes or audit rows | Configure `retention.nodeTtl` (e.g., `168h`), `snapshotTtl` (`720h`), and `auditTtl` (`2160h`). |
| **Enterprise Compliance** | Need for native OIDC (`RS256`/`ES256`), SCIM 2.0, or PostgreSQL RLS | Available in the optional **Self-Hosted Enterprise** edition (offline Ed25519 license, zero phone-home). |

---

## Related Documentation

- **[User & Deployment Guide](./USER_AND_DEPLOY_GUIDE.md)** — Helm installation, CLI flags, and troubleshooting.
- **[InfoSec & Procurement Brief](./INFOSEC_BRIEF.md)** — 1-page executive summary for CISOs, security reviews, and procurement teams.
- **[Licensing FAQ (AGPL v3.0)](./LICENSING_FAQ.md)** — Scenario matrix, AGPL §13 overview, OSS vs. Enterprise boundary, and dependency licenses.
- **[Kubernetes & Grafana Beyla eBPF Guide](./KUBERNETES_BEYLA.md)** — Deploying Beyla and AINE securely on Kubernetes.
- **[Architecture Overview](../ARCHITECTURE.md)** — Internal boundaries and OSS vs. Enterprise build-tag isolation.
