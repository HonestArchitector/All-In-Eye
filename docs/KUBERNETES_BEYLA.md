# All In Eye — Enterprise, Kubernetes & eBPF Beyla Guide

## 1. PostgreSQL Storage Backend
All In Eye automatically selects PostgreSQL when `-db` (or `AINE_DB`) starts with `postgres://` or `postgresql://`:

```bash
./aine -db "postgres://aine:secret@localhost:5432/aine?sslmode=disable" -config ./aine.yaml
```

Schema tables are created idempotently on startup with full `workspace_id` isolation. The MCP binary (`aine-mcp -db postgres://...`) supports PostgreSQL with the same DSN.

## 2. Multi-Tenant Workspaces & RBAC / SSO
Enable authentication in `aine.yaml`:
- **Static API Tokens:** `Authorization: Bearer <token>` or `X-Atlas-Token: <token>` with `viewer`, `editor`, or `admin` role and optional workspace scoping.
- **HS256 JWT:** `auth.jwtSecret` validates standard Bearer JWTs (`sub`, `email`, `role`, `workspaces`, `exp`).
- **Reverse-Proxy SSO / OIDC:** `auth.trustedProxyHeaders: true` integrates with `oauth2-proxy`, Keycloak, Pomerium, Authelia, or Cloudflare Access (`X-Auth-User`, `X-Auth-Email`, `X-Auth-Role`, `X-Auth-Groups`).
- **Workspace Header:** Pass `X-Atlas-Workspace: <id>` (or `?workspace=<id>`) on API/OTLP calls.
- **Read-Only Plan Sharing:** Editors can generate a public read-only link (`POST /api/drafts/{id}/share` → `/?share=<token>`) accessible without login (`GET /api/share/{token}`) for RFCs, ADRs, and Slack.

## 3. Kubernetes Discovery
Two ways to populate topology from Kubernetes:
1. **Pull Scraper (`aine.yaml`):** Configure `scrape.kubernetes` (in-cluster ServiceAccount or external `apiServer` + `token`). Manifests are provided in `deploy/k8s/aine-deployment.yaml`.
2. **Push YAML Ingest:** Upload multi-document Kubernetes manifests via `Sources ▾ → Import Kubernetes YAML` or:
   ```bash
   curl -X POST http://localhost:8080/api/ingest/k8s --data-binary @k8s-manifests.yaml
   ```

## 4. Zero-Code eBPF Instrumentation (Grafana Beyla)
Deploy `deploy/k8s/beyla-daemonset.yaml` to capture live HTTP, gRPC, and database/cache traffic across cluster workloads without modifying application code.

All In Eye automatically:
- Recognizes `telemetry.sdk.name: beyla` (`source: "beyla"`).
- Resolves service names from `k8s.deployment.name` / `k8s.statefulset.name` when `service.name` is `unknown_service:*`.
- Normalizes Kubernetes cluster DNS peers (`billing.payments.svc.cluster.local` → `billing`).
- Extracts `gRPC` (`rpc.system`, `rpc.service`, `rpc.method`) and span latency (`startTimeUnixNano` → `endTimeUnixNano`).
