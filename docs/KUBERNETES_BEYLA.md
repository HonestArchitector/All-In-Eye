# Kubernetes & Zero-Code eBPF Observability (Grafana Beyla)

Instrumenting dozens of polyglot microservices (Go, Java, Python, Node.js, .NET, Rust, or third-party binaries) with OpenTelemetry SDKs can take weeks. By pairing **Grafana Beyla** (an eBPF-based auto-instrumentation agent) with **All In Eye**, you can discover live HTTP, gRPC, database, cache, and messaging architecture across an entire Kubernetes cluster **without modifying a single line of application code**.

---

## 1. How Zero-Code eBPF Discovery Works

Beyla runs as a lightweight `DaemonSet` on each Kubernetes worker node. Using Linux kernel eBPF probes, it observes socket and protocol traffic directly in kernel space, enriches spans with Kubernetes metadata (`k8s.deployment.name`, `k8s.namespace.name`), and ships standard OTLP traces to All In Eye.

```mermaid
flowchart LR
    subgraph Node["Kubernetes Worker Node"]
        direction TB
        Pods["Application Pods<br/>(Go · Java · Python · Node · .NET)<br/>Zero SDK Changes"]
        Kernel["Linux Kernel (eBPF Probes)<br/>Captures HTTP · gRPC · SQL · Redis · Kafka"]
        Beyla["Grafana Beyla DaemonSet<br/>(hostPID: true)<br/>Enriches k8s.deployment.name"]
        Pods --> Kernel --> Beyla
    end

    subgraph Obs["Observability Namespace"]
        AINE["All In Eye (AINE)<br/>POST /v1/traces (:8080)<br/>or OTLP/gRPC (:4317)"]
        Norm["OTLP + Beyla Normalizer<br/>• Resolve k8s.deployment.name<br/>• Trim .svc.cluster.local DNS<br/>• Scrub PII & IDs<br/>• Compute RED Latency / Errors"]
        DB[("PostgreSQL HA<br/>(or SQLite)")]
        UI["Live Architecture Map<br/>& Observability Hub"]
        AINE --> Norm --> DB --> UI
    end

    Beyla -->|"OTLP/HTTP JSON<br/>http://aine.observability.svc.cluster.local:8080/v1/traces"| AINE
```

### What All In Eye Does Automatically for Beyla Spans

All In Eye includes first-class Beyla normalization in `backend/internal/ingest/otlp.go`:

- **Source Tagging:** Recognizes `telemetry.sdk.name: beyla` (or `telemetry.distro.name`) and labels discovered entities with `source: "beyla"`.
- **Automatic Service Naming:** When Beyla emits a generic `service.name` (`unknown_service:*` or empty), All In Eye resolves the real workload name in priority order: `k8s.deployment.name` → `k8s.statefulset.name` → `k8s.daemonset.name` → `k8s.container.name` → `k8s.pod.name`.
- **Cluster DNS Normalization:** Strips Kubernetes DNS suffixes from peer targets (for example, `billing.payments.svc.cluster.local` becomes `billing`) so client calls cleanly link to the target service card.
- **Protocol & Resource Extraction:** Extracts normalized `HTTP/REST` routes, `gRPC` (`rpc.system`, `rpc.service`, `rpc.method`), `PostgreSQL`/`MySQL`/`MongoDB` tables, normalized `Redis` key prefixes, `Kafka` topics, `RabbitMQ` queues, and span latency (`startTimeUnixNano` → `endTimeUnixNano`) for RED metrics.

---

## 2. Prerequisites

| Requirement | Minimum / Recommended | Why It Matters |
| :--- | :--- | :--- |
| **Linux Kernel** | Kernel `>= 5.8` with **BTF** enabled (`/sys/kernel/btf/vmlinux`) | Required by Grafana Beyla to attach CO-RE eBPF programs without kernel headers. |
| **Kubernetes** | `1.24+` | Standard `apps/v1` DaemonSet, RBAC, and `PodDisruptionBudget`. |
| **Pod Security** | Namespace allowing `privileged: true` and `hostPID: true` for Beyla | Beyla needs kernel-level process inspection on each node. All In Eye itself runs strictly **non-root** (`10001:10001`). |
| **All In Eye** | Deployed in `observability` namespace (SQLite or PostgreSQL HA) | Target for OTLP traces on `:8080/v1/traces` (HTTP) or `:4317` (gRPC). |

---

## 3. Step-by-Step Setup

### Step 1: Deploy All In Eye on Kubernetes (PostgreSQL HA)

All In Eye automatically uses PostgreSQL whenever `-db` (or `AINE_DB`) starts with `postgres://` or `postgresql://`. Schema tables are created idempotently on startup with full `workspace_id` isolation.

You can deploy All In Eye using either the official Helm chart (recommended) or the raw Kubernetes manifest in [`deploy/k8s/aine-deployment.yaml`](../deploy/k8s/aine-deployment.yaml):

```bash
kubectl create namespace observability

# Store PostgreSQL DSN in a Kubernetes Secret
kubectl -n observability create secret generic aine-secrets \
  --from-literal=postgres-dsn='postgres://aine:STRONG_PASSWORD@postgres.observability.svc:5432/aine?sslmode=require'

# Install All In Eye (2 replicas with PodDisruptionBudget + leader-elected background jobs)
helm upgrade --install aine deploy/helm/aine \
  --namespace observability \
  --set replicaCount=2
```

> [!NOTE]
> The CLI tools also support PostgreSQL natively: `aine-mcp -db "postgres://..."` reads from the exact same database DSN.

### Step 2: Deploy the Grafana Beyla DaemonSet

Apply the ready-to-use manifest at [`deploy/k8s/beyla-daemonset.yaml`](../deploy/k8s/beyla-daemonset.yaml):

```bash
kubectl apply -f deploy/k8s/beyla-daemonset.yaml
```

Below is the annotated manifest so you can tailor ports, namespaces, or authentication headers to your cluster:

```yaml
apiVersion: apps/v1
kind: DaemonSet
metadata:
  name: beyla-ebpf
  namespace: observability
  labels:
    app: beyla-ebpf
spec:
  selector:
    matchLabels:
      app: beyla-ebpf
  template:
    metadata:
      labels:
        app: beyla-ebpf
    spec:
      hostPID: true                        # Required so eBPF can inspect container processes on the host
      containers:
        - name: beyla
          image: grafana/beyla:1.9
          securityContext:
            privileged: true               # Grants eBPF probe attachment permissions (see Hardening note below)
          env:
            - name: BEYLA_OPEN_PORT
              value: "80,443,3000-9999"    # Ports to auto-instrument across pods on the node
            - name: BEYLA_KUBE_METADATA_ENABLE
              value: "true"                # Enriches spans with k8s.deployment.name / namespace
            - name: OTEL_EXPORTER_OTLP_TRACES_ENDPOINT
              value: "http://aine.observability.svc.cluster.local:8080/v1/traces"
            - name: OTEL_EXPORTER_OTLP_PROTOCOL
              value: "http/json"           # Matches AINE's /v1/traces endpoint (protobuf & gzip also supported)
            - name: BEYLA_TRACE_PRINTER
              value: "disabled"            # Avoids noisy stdout span dumps in production
```

> [!IMPORTANT]
> **If `auth.enabled: true` in `aine.yaml`:** Create a scoped `editor` API token (`POST /api/tokens`) and pass it to Beyla via an environment variable backed by a Kubernetes Secret:
> ```yaml
> - name: OTEL_EXPORTER_OTLP_HEADERS
>   value: "Authorization=Bearer $(AINE_INGEST_TOKEN),X-Atlas-Workspace=production"
> ```
> **Hardening note:** If your cluster restricts `privileged: true`, you can replace it with fine-grained Linux capabilities (`BPF`, `PERFMON`, `SYS_PTRACE`, `NET_RAW`, `DAC_READ_SEARCH`, `CHECKPOINT_RESTORE`) on kernels `>= 5.8`, depending on your container runtime and Beyla version.

### Step 3: Complement Beyla with Static Kubernetes Discovery (Optional)

Beyla discovers **active runtime traffic**. To also see idle services, Ingresses, and deployments that have not received traffic yet, pair Beyla with Kubernetes API discovery:

1. **In-Cluster Pull Scraper (`aine.yaml`):**
   ```yaml
   scrape:
     interval: 60s
     kubernetes:
       - name: In-Cluster K8s
         # Omit apiServer and token to automatically use the mounted ServiceAccount
         namespaces:
           - default
           - production
   ```
   The Helm chart and `deploy/k8s/aine-deployment.yaml` automatically create a read-only `ClusterRole` (`get`, `list` on `services`, `deployments`, `statefulsets`, `ingresses`).
2. **Push Kubernetes YAML (CI/CD or Web UI):**
   Upload multi-document Kubernetes manifests via **Sources ▾ → Import Kubernetes YAML** or via HTTP:
   ```bash
   curl -X POST http://localhost:8080/api/ingest/k8s \
     -H "Authorization: Bearer $AINE_TOKEN" \
     -H "X-Atlas-Workspace: production" \
     --data-binary @k8s-manifests.yaml
   ```

---

## 4. Multi-Tenant Workspaces & RBAC on Kubernetes

When multiple teams or environments (`staging`, `production`) share one All In Eye deployment:

- **Workspace Isolation:** Pass `X-Atlas-Workspace: <workspace-id>` (or `?workspace=<id>`) on API and OTLP requests.
- **Authentication Options (`aine.yaml`):**
  - **Hashed API Tokens (`POST /api/tokens`):** Recommended for Beyla, OTel Collectors, and CI/CD pipelines (`Authorization: Bearer <token>` or `X-Atlas-Token: <token>`).
  - **HS256 JWT (`auth.jwtSecret` / `security.jwtSecretFile`):** Standard Bearer JWTs (`sub`, `email`, `role`, `workspaces`, `exp`).
  - **Reverse-Proxy SSO (`auth.trustedProxyHeaders: true` + `trustedProxyCidrs`):** Integrates with `oauth2-proxy`, Keycloak, Pomerium, Authelia, or Cloudflare Access (`X-Auth-User`, `X-Auth-Email`, `X-Auth-Role`, `X-Auth-Groups`).
- **Read-Only Share Links:** Editors can share architecture boards (`POST /api/drafts/{id}/share` → `/?share=<token>`) with optional TTL (`ttlHours` / `expiresAt`) for RFCs and Slack without exposing internal login credentials.

---

## 5. Verification Checklist

Run these checks right after applying `beyla-daemonset.yaml`:

```bash
# 1. Confirm Beyla pods are Running on every worker node
kubectl -n observability get daemonset beyla-ebpf
kubectl -n observability get pods -l app=beyla-ebpf -o wide

# 2. Check Beyla logs for eBPF attachment or OTLP export errors
kubectl -n observability logs -l app=beyla-ebpf --tail=50

# 3. Verify All In Eye is receiving OTLP batches and discovering services
kubectl -n observability port-forward svc/aine 8080:8080 &
curl -sf http://localhost:8080/metrics | grep -E "atlas_(otlp_batches_total|otlp_errors_total|topology_services|topology_edges)"
```

**What you should see:**
- All `beyla-ebpf` pods in `Running` state with `0` restarts.
- `atlas_otlp_batches_total` increasing steadily and `atlas_otlp_errors_total` staying at `0`.
- `atlas_topology_services` and `atlas_topology_edges` reflecting your cluster workloads inside `http://localhost:8080`.

---

## 6. Troubleshooting

| Symptom | Root Cause | Solution |
| :--- | :--- | :--- |
| Beyla pod crashes with `BTF` or `bpf_prog_load` error | Worker node Linux kernel is `< 5.8` or lacks `/sys/kernel/btf/vmlinux`. | Upgrade node OS/kernel (e.g., Bottlerocket, Ubuntu 22.04+, EKS AL2023, GKE COS) or fall back to an OTel Collector + SDKs ([Connecting Services](./CONNECTING_SERVICES.md)). |
| DaemonSet pod blocked by Pod Security Admission | Namespace enforces `restricted` Pod Security Standard. | Label the `observability` namespace with `pod-security.kubernetes.io/enforce=privileged` (only for the namespace hosting Beyla). |
| Services appear as `unknown_service:*` | Beyla lacks RBAC permissions to read Kubernetes pod/deployment metadata. | Ensure `BEYLA_KUBE_METADATA_ENABLE=true` and bind a read-only `ServiceAccount` (`get`, `list`, `watch` on `pods`, `replicasets`, `services`) to the Beyla DaemonSet. |
| No spans captured for a specific service | Service listens on a port outside `BEYLA_OPEN_PORT`. | Expand `BEYLA_OPEN_PORT` (e.g., `"80,443,3000-9999,18080"`) or configure `BEYLA_OPEN_PORT` / `BEYLA_EXECUTABLE_NAME` per Beyla docs. |
| `401 Unauthorized` in Beyla logs | `auth.enabled: true` on All In Eye, but Beyla is not sending a token. | Mint an `editor` token via `POST /api/tokens` and configure `OTEL_EXPORTER_OTLP_HEADERS`. |
| `429 Too Many Requests` in Beyla logs | Multiple Beyla pods exceed `security.otlpRateLimitRps`. | Raise `security.otlpRateLimitRps` and `security.otlpRateLimitBurst` in `aine.yaml` (dedicated limit for `/v1/traces`). |

---

## Next Steps

- **[Connecting Services](./CONNECTING_SERVICES.md)** — Compare eBPF Beyla with OTel SDKs, OTel Collector, and pull scrapers.
- **[User & Deployment Guide](./USER_AND_DEPLOY_GUIDE.md)** — Full Helm configuration, probes, and day-to-day UI guide.
- **[Security, Privacy & HA Guide](./SECURITY.md)** — Production hardening, PII scrubbing, and audit logging.
