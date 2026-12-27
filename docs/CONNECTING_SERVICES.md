# Connecting Services & Infrastructure to All In Eye (AINE)

All In Eye (AINE) builds a unified, live architecture map of your distributed system without forcing you to rewrite services, install proprietary agents, or manually maintain diagrams. Instead, AINE **fuses multiple non-invasive discovery sources** — runtime OpenTelemetry/eBPF traffic, declarative Docker Compose & Kubernetes manifests, read-only infrastructure pull scrapers, static code facts, and editable planning boards — into a single normalized topology graph.

This guide walks through all **five connection methods**, helps you choose the right combination for your stack, and gives copy-pasteable configurations for custom services, **PostgreSQL, MySQL, MongoDB, Redis, Kafka, RabbitMQ, Docker, and Kubernetes**.

---

## Which Connection Method Should I Choose?

Use this decision tree to pick the fastest starting point for your environment. Most teams start with **one** method (usually OTLP/Beyla or Docker Compose) and layer on pull scrapers or Iris `facts.json` as they go.

```mermaid
flowchart TD
    Start["What do you want to put on the map?"] --> Q1{"Do you want live traffic,<br/>latency & error rates?"}

    Q1 -- "Yes" --> Q2{"Can you instrument apps<br/>with OpenTelemetry SDKs?"}
    Q2 -- "Yes (or already have OTel)" --> M1A["Method 1A: OTLP/HTTP (:8080) or OTLP/gRPC (:4317)<br/>Services, HTTP/gRPC, DB tables, Redis, Kafka/RabbitMQ + RED metrics"]
    Q2 -- "No (zero-code / legacy)" --> M1B["Method 1B: Grafana Beyla (eBPF)<br/>Zero-code kernel discovery -> OTLP into AINE"]

    Q1 -- "No (static / fast start)" --> Q3{"Do you have Compose or<br/>Kubernetes YAML files?"}
    Q3 -- "Yes" --> M2["Method 2: Declarative Ingest<br/>POST /api/ingest/compose or /api/ingest/k8s"]
    Q3 -- "No" --> Q4{"Do you want full broker/DB<br/>inventory (even unused topics/tables)?"}

    Q4 -- "Yes" --> M3["Method 3: Read-Only Pull Scrapers (aine.yaml)<br/>Kafka, RabbitMQ, PostgreSQL, Docker, Kubernetes"]
    Q4 -- "No" --> Q5{"Internal code modules<br/>or future To-Be design?"}

    Q5 -- "Code modules & DB bindings" --> M4["Method 4: Iris facts.json<br/>POST /api/services/{id}/snapshot"]
    Q5 -- "Future To-Be / External SaaS" --> M5["Method 5: Editable Planning Boards<br/>Fork to Board or Blank Board in UI"]
```

### Comparison of All 5 Methods

| Method | What It Discovers | Requirements & Effort | Live vs. Static | Supported Infrastructure | Best For |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1. Runtime Telemetry (OTLP & Grafana Beyla)** | Services, HTTP/gRPC calls, DB tables, Redis key prefixes, Kafka topics, RabbitMQ queues, **RED metrics**, traces & logs | Low — point existing OTel exporter or deploy Beyla DaemonSet (zero app code changes) | **Live** (real traffic, auto-updates via 3s batch aggregator) | PostgreSQL, MySQL, MongoDB, Redis, Kafka, RabbitMQ, HTTP/REST, gRPC | Production/staging truth, incident triage, latency & error visibility |
| **2. Declarative Configs (Compose & K8s YAML)** | Services, infrastructure containers, `depends_on` & env-var edges, K8s Deployments/StatefulSets/Services/Ingresses | Minimal — 1 `curl` command or `-compose` startup flag | **Static** (point-in-time snapshot; re-push in CI) | PostgreSQL, MySQL, MongoDB, Redis, Kafka, RabbitMQ, Docker, Kubernetes | 30-second onboarding, local dev, CI/CD & PR Bot diffs |
| **3. Read-Only Pull Scrapers (`aine.yaml`)** | Every Kafka topic, RabbitMQ queue/exchange, PostgreSQL table, Docker container, K8s workload — **including idle/orphan resources** | Low — add read-only credentials to `aine.yaml` | **Periodic Live** (default every `60s`, HA leader-elected) | Kafka, RabbitMQ, PostgreSQL, Docker, Kubernetes *(Cloud AWS/GCP/Azure in Enterprise)* | Discovering unused/orphan topics & tables, full infrastructure inventory |
| **4. Code-Level Facts (Iris `facts.json`)** | Internal service modules, Clean Architecture layers, classes/types, internal edges, and code-to-table/topic bindings | Medium — generate `facts.json` in CI and push via HTTP | **Static** (per release/commit) | Any language conforming to `iris-facts.schema.json` | Double-click code drill-down, tracing a DB table or topic to exact source files |
| **5. Manual Modeling (Editable Boards)** | Planned `To-Be` services, external SaaS (Stripe, Twilio), legacy systems, notes & review comments | Zero infra — draw directly in the UI | **Manual** (isolated from Live map) | Anything (custom services, queues, DBs, external APIs) | Architecture RFCs, strangler-fig migrations, onboarding workshops |

---

## How Multiple Sources Merge Cleanly

You do **not** have to pick only one method. AINE assigns deterministic, lowercase slug IDs (`svc:<name>`, `container:<kind>`, `res:<container>:<name>`, `edge:<from>:<to>`) so every source enriches the **same** graph nodes instead of creating duplicates:

```mermaid
flowchart LR
    subgraph Sources["Discovery & Ingestion Sources"]
        OTLP["OTLP / Beyla<br/>(Runtime Spans & Logs)"]
        YAML["Compose / K8s YAML<br/>(Declarative Manifests)"]
        Scrapers["Pull Scrapers<br/>(Kafka, RabbitMQ, PG, Docker, K8s)"]
        Iris["Iris facts.json<br/>(Code-Level Snapshots)"]
        Boards["UI Board Editor<br/>(Fork / Blank Boards)"]
    end

    subgraph Core["All In Eye (AINE) Single Binary"]
        Scrub["PII Scrubber &<br/>Cardinality Normalizer"]
        Agg["In-Memory Batch<br/>Aggregator (3s flush)"]
        Store["Topology Store<br/>(SQLite / PostgreSQL HA)"]
        Ring["Live Telemetry<br/>Ring Buffer"]
    end

    subgraph Views["Unified Experience"]
        LiveMap["Live Map (Read-Only)<br/>+ RED Metrics & Findings"]
        ObsHub["Observability Hub<br/>(Traces, Logs, Errors)"]
        Drill["Code-Level<br/>Service Drill-Down"]
        Plan["Editable Planning Boards<br/>(As-Is -> To-Be)"]
    end

    OTLP --> Scrub
    Scrub --> Agg
    Scrub --> Ring
    Agg --> Store
    YAML --> Store
    Scrapers --> Store
    Iris --> Store

    Store --> LiveMap
    Store --> Drill
    Ring --> ObsHub
    LiveMap -. "Fork to Board" .-> Plan
    Boards --> Plan
```

> [!TIP]
> **Multi-Workspace Targeting:** Every HTTP ingestion endpoint supports workspace scoping via the `?workspace=<id>` query parameter or the `X-Atlas-Workspace: <id>` header (defaults to `default`). If authentication is enabled in `aine.yaml`, include `-H "Authorization: Bearer <your-token>"` (requires the `editor` role for ingestion endpoints and `admin` for `/api/scrape/run`).

---

## Method 1: Runtime Telemetry (OTLP & Grafana Beyla)

Runtime telemetry is the richest source of truth in AINE. By receiving standard OpenTelemetry spans (from your existing SDKs, an OpenTelemetry Collector, or **Grafana Beyla** eBPF), AINE automatically discovers:

- **Services:** Extracted from `service.name` (if absent or `unknown_service:*`, AINE automatically falls back to `k8s.deployment.name`, `k8s.statefulset.name`, `k8s.daemonset.name`, `k8s.container.name`, or `k8s.pod.name`).
- **Service-to-Service HTTP & gRPC Calls:** Client spans (`kind = 3`) using `peer.service`, `server.address`, `net.peer.name`, or `network.peer.address`. Kubernetes cluster DNS suffixes like `billing.payments.svc.cluster.local` are automatically normalized to `billing`.
- **Databases (PostgreSQL, MySQL, MongoDB):** Spans with `db.system` automatically create the corresponding database container zone and table/collection sub-resources (using `db.collection.name`, `db.sql.table`, or extracting table names from SQL `FROM`/`INTO`/`UPDATE`/`JOIN` clauses).
- **Redis Caches:** Spans with `db.system = "redis"` create a `Redis` container zone and collapse high-cardinality keys into logical cache prefixes (e.g., `GET user-session:98124` becomes `user-session:*`).
- **Messaging (Kafka & RabbitMQ):** Spans with `messaging.system` create `Kafka` topics or `RabbitMQ` queues, automatically orienting arrows from **Producer → Topic/Queue** and **Topic/Queue → Consumer** (`kind = 5` or `receive`/`process`/`consume`).
- **Live RED Metrics & Observability Hub:** Edge `Avg/P95 Latency`, `RPS`, and `Error Rate %` are computed automatically, while trace waterfalls, error logs, and error inbox items populate the in-map Observability Hub.

![Observability Hub showing live OTLP traces, logs, and errors correlated with the map](./assets/observability-hub.png)
*The Observability Hub correlates OTLP traces, logs, and errors directly with nodes and edges on the Live map.*

### Supported OTLP Endpoints & High-Throughput Buffering

| Protocol | Endpoint / Port | Supported Formats | How to Enable |
| :--- | :--- | :--- | :--- |
| **OTLP/HTTP Traces** | `POST http://<aine>:8080/v1/traces` | `application/json`, `application/x-protobuf` (+ `gzip`) | Enabled by default |
| **OTLP/HTTP Logs** | `POST http://<aine>:8080/v1/logs` | `application/json` (+ `gzip`) | Enabled by default |
| **OTLP/HTTP Metrics** | `POST http://<aine>:8080/v1/metrics` | `application/json` (+ `gzip`) | Enabled by default |
| **OTLP/gRPC (h2c) Traces** | `grpc://<aine>:4317` | Protobuf (`TraceService/Export`, + `gzip`) | Pass `-grpc-addr :4317`, set `AINE_GRPC_ADDR=:4317`, or set `otlp.grpcAddr: ":4317"` in `aine.yaml` |

All incoming trace batches pass through AINE's in-memory **Batch Aggregator** (default `flushInterval: 3s`, `maxPending: 500`) to decouple high-throughput telemetry from database writes. You can tune it in `aine.yaml`:

```yaml
otlp:
  grpcAddr: ":4317"
  flushInterval: "3s"
  maxPending: 500
```

### Option 1A: Point Existing OpenTelemetry SDKs or Collector at AINE

**Direct from any OpenTelemetry SDK (Go, Node.js, Python, Java, .NET, Rust):**

```bash
# Using OTLP/HTTP (default port 8080)
export OTEL_SERVICE_NAME="order-service"
export OTEL_EXPORTER_OTLP_PROTOCOL="http/protobuf"   # or "http/json"
export OTEL_EXPORTER_OTLP_ENDPOINT="http://aine:8080"

# Or using OTLP/gRPC (when AINE is started with -grpc-addr :4317)
export OTEL_EXPORTER_OTLP_PROTOCOL="grpc"
export OTEL_EXPORTER_OTLP_ENDPOINT="http://aine:4317"
```

**Fan-out from an existing OpenTelemetry Collector** (keep your existing Jaeger/Tempo/Grafana pipeline untouched and mirror traces/logs to AINE):

```yaml
exporters:
  otlphttp/aine:
    endpoint: "http://aine:8080"
    headers:
      # Optional: only needed when auth.enabled: true in aine.yaml
      Authorization: "Bearer ${AINE_CI_TOKEN}"
      # Optional: target a specific workspace
      X-Atlas-Workspace: "production"

service:
  pipelines:
    traces:
      receivers: [otlp]
      processors: [batch]
      exporters: [otlp/tempo, otlphttp/aine]
    logs:
      receivers: [otlp]
      processors: [batch]
      exporters: [otlphttp/loki, otlphttp/aine]
```

> [!TIP]
> For high-throughput production clusters, use the ready-to-run **[`deploy/otel/otel-collector-aine-fanout.yaml`](../deploy/otel/otel-collector-aine-fanout.yaml)** config (`otelcol-contrib`). It runs AINE on a separate `traces/aine` pipeline with healthcheck filtering, `probabilistic_sampler` (`20%` default — lower to `5–10%` at high RPS), `batch`, and `gzip` compression so your primary tracing backend stays untouched.

### Option 1B: Zero-Code Discovery with Grafana Beyla (eBPF)

If you have legacy services, polyglot binaries, or simply don't want to add OpenTelemetry SDKs to every repo, deploy **Grafana Beyla** alongside your workloads. Beyla inspects Linux kernel sockets via eBPF and emits standard OTLP traces that AINE recognizes automatically (tagging them with source `beyla`).

**Quick Docker / sidecar Beyla configuration:**

```yaml
services:
  beyla:
    image: grafana/beyla:latest
    pid: "host"
    privileged: true
    environment:
      BEYLA_OPEN_PORT: "8080,8081,9000"
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://aine:4317"
      OTEL_EXPORTER_OTLP_PROTOCOL: "grpc"
```

For full Kubernetes DaemonSet manifests, RBAC, and namespace filtering, see the dedicated **[Kubernetes & Grafana Beyla Setup Guide](./KUBERNETES_BEYLA.md)**.

<details>
<summary>Copy-pasteable <code>curl</code> smoke test for <code>POST /v1/traces</code></summary>

Send a single synthetic span from `order-service` to PostgreSQL `orders` table to verify OTLP/HTTP ingestion immediately:

```bash
curl -X POST "http://localhost:8080/v1/traces" \
  -H "Content-Type: application/json" \
  -d '{
    "resourceSpans": [{
      "resource": {
        "attributes": [
          {"key": "service.name", "value": {"stringValue": "order-service"}}
        ]
      },
      "scopeSpans": [{
        "spans": [{
          "name": "INSERT orders",
          "kind": 3,
          "startTimeUnixNano": "1735000000000000000",
          "endTimeUnixNano": "1735000000018000000",
          "attributes": [
            {"key": "db.system", "value": {"stringValue": "postgresql"}},
            {"key": "db.collection.name", "value": {"stringValue": "orders"}},
            {"key": "db.operation.name", "value": {"stringValue": "INSERT"}}
          ],
          "status": {"code": 1}
        }]
      }]
    }]
  }'
```

Expected response: `{"partialSuccess":{}}`. Wait ~3 seconds (default aggregator flush) and refresh the map.

</details>

### Built-in PII Scrubbing & Cardinality Normalization

Before any span attribute enters topology labels or storage, AINE scrubs sensitive values and collapses high-cardinality IDs so your map stays clean and safe to share:

| Raw Runtime Input | Stored in AINE | Rule Applied |
| :--- | :--- | :--- |
| `GET /api/users/550e8400-e29b-41d4-a716-446655440000/orders/42` | `GET /api/users/:id/orders/:id` | UUIDs, numeric IDs, and 16+ hex segments collapsed to `:id` |
| `GET /api/accounts/alice@example.com` | `GET /api/accounts/:email` | Email addresses redacted to `<email>` / `:email` |
| `POST /api/verify/+1-555-867-5309` | `POST /api/verify/:phone` | International phone numbers redacted to `<phone>` / `:phone` |
| `eyJhbGciOi...` or `sk_live_...` / `ghp_...` / `AKIA...` | `<jwt>` / `<redacted>` | JWTs and known API key prefixes scrubbed before persistence |
| `GET session-cache:98412:profile` (Redis) | `session-cache:*` | Redis command verb stripped, IDs collapsed to `*` (max 2 prefix segments) |

---

## Method 2: Declarative Configs (Docker Compose & Kubernetes YAML)

If you want a map in **under 30 seconds** without touching running infrastructure or waiting for live traffic, ingest your existing `docker-compose.yml` or Kubernetes manifests directly.

![Live Architecture Map in Dark Theme showing services and infrastructure zones](./assets/live-dark.png)
*Services and infrastructure containers (PostgreSQL, Kafka, Redis, RabbitMQ) rendered as clean, obstacle-routed zones.*

### Ingesting `docker-compose.yml`

**Option A — Ingest via HTTP API (recommended for CI/CD and running instances):**

```bash
curl -X POST "http://localhost:8080/api/ingest/compose?workspace=default" \
  -H "Content-Type: application/x-yaml" \
  --data-binary @./docker-compose.yml
```

**Option B — Ingest automatically on startup:**

```bash
./aine -compose ./docker-compose.yml -addr :8080
# or via environment variable:
AINE_COMPOSE=./docker-compose.yml ./aine
```

**What AINE creates from `docker-compose.yml`:**
- **Infrastructure Containers:** Any service whose image or name matches `postgres`/`postgis`/`timescaledb`, `mysql`/`mariadb`, `mongo`, `redis`/`valkey`/`keydb`, `kafka`/`redpanda`, or `rabbit`/`amqp` is automatically rendered as a dedicated infrastructure container zone.
- **Custom Services:** All other services in the compose file become application service nodes (`svc:<name>`).
- **Directed Edges:** Created automatically from both `depends_on` (list or map syntax) and `environment` connection strings/hostnames referencing other services (e.g., `DATABASE_URL=postgres://user:pass@postgres:5432/app`).

### Ingesting Kubernetes YAML

Push any multi-document Kubernetes manifest file (`Deployment`, `StatefulSet`, `Service`, `Ingress`) to `/api/ingest/k8s`:

```bash
curl -X POST "http://localhost:8080/api/ingest/k8s?workspace=production" \
  -H "Content-Type: application/x-yaml" \
  --data-binary @./k8s-manifests.yaml
```

AINE extracts workloads, groups them by namespace/domain, detects infrastructure StatefulSets/Deployments, and wires edges from Ingress routes and environment variable references.

---

## Method 3: Read-Only Infrastructure Pull Scrapers (`aine.yaml`)

Runtime telemetry only shows resources that actively received traffic. **Read-only pull scrapers** fill the gap by periodically querying your brokers, databases, and orchestrators directly — surfacing **every** Kafka topic, RabbitMQ queue, PostgreSQL table, and running container, including idle or orphan resources.

All five OSS scrapers are built with **pure Go standard library** (zero heavy external drivers), execute strictly read-only metadata calls with a 10-second per-target timeout, and automatically coordinate via PostgreSQL advisory locks (`pg_try_advisory_lock`) when running multiple HA replicas.

Start AINE with your configuration file:

```bash
./aine -config ./aine.yaml -addr :8080
# or via environment variable:
AINE_CONFIG=./aine.yaml ./aine
```

> [!NOTE]
> **Environment Variables & Secret Files:** `aine.yaml` expands `${ENV_VAR}` placeholders automatically. For production deployments (Docker Secrets / Kubernetes mounted volumes), RabbitMQ and PostgreSQL scrapers also support `passwordFile: /run/secrets/...` so passwords never appear in YAML or environment variables.

### Complete OSS Pull Scraper Configuration (`aine.yaml`)

```yaml
scrape:
  # Polling interval (default: 60s, minimum: 5s)
  interval: 60s

  # 1. Apache Kafka / Redpanda (pure-Go MetadataRequest v1 — discovers all topics)
  kafka:
    - name: Kafka
      brokers:
        - kafka-broker-1:9092
        - kafka-broker-2:9092
      excludeInternal: true   # hides __consumer_offsets and internal topics

  # 2. RabbitMQ (Management HTTP API — discovers queues & non-internal exchanges)
  rabbitmq:
    - name: RabbitMQ
      managementUrl: http://rabbitmq:15672
      username: aine_readonly
      password: "${RABBITMQ_PASSWORD}"
      # passwordFile: /run/secrets/rabbitmq_password
      vhost: "/"

  # 3. PostgreSQL (Wire Protocol v3 — queries information_schema.tables only)
  postgres:
    - name: PostgreSQL
      host: postgres.internal
      port: 5432
      database: app
      user: aine_readonly
      password: "${POSTGRES_PASSWORD}"
      # passwordFile: /run/secrets/pg_password
      schemas:
        - public
        - billing

  # 4. Docker Engine (read-only GET /containers/json)
  docker:
    - name: Local Docker
      host: unix:///var/run/docker.sock   # or http://docker-proxy:2375

  # 5. Kubernetes API (Deployments, StatefulSets, Services, Ingresses)
  kubernetes:
    - name: Production Cluster
      # Omit apiServer, token, and caFile when running in-cluster with a ServiceAccount.
      # For external clusters, set apiServer, token (or tokenFile), and caFile.
      namespaces:
        - default
        - payments
        - checkout
```

<details>
<summary>Least-privilege read-only PostgreSQL user setup</summary>

AINE's PostgreSQL scraper only queries `information_schema.tables` — it never reads table rows. Create a dedicated metadata-only role:

```sql
CREATE ROLE aine_readonly WITH LOGIN PASSWORD 'replace-with-strong-password';
GRANT CONNECT ON DATABASE app TO aine_readonly;
GRANT USAGE ON SCHEMA public TO aine_readonly;
```

*(Note: AINE's pure-stdlib PostgreSQL wire scraper supports `trust`, `cleartext`, and `md5` authentication.)*

</details>

> [!NOTE]
> **Cloud Managed Inventory Scrapers (`scrape.cloud`):** Automated pull scrapers for managed cloud services (**AWS RDS/MSK/SQS**, **GCP Cloud SQL/PubSub**, **Azure Service Bus/CosmosDB**) are available in **All In Eye Self-Hosted Enterprise**. In OSS, managed cloud databases and brokers still appear automatically on your map whenever services communicate with them via OTLP/Beyla or when declared in Compose/K8s YAML.

### How Redis, MySQL, and MongoDB Appear on the Map

> [!IMPORTANT]
> **No dedicated pull scraper is needed for Redis, MySQL, or MongoDB.**
> Unlike Kafka or PostgreSQL, Redis keys are high-cardinality ephemeral values and MySQL/MongoDB schemas are discovered directly from traffic and manifests. In OSS, these datastores appear on your map through **three built-in paths**:
>
> 1. **OTLP & Grafana Beyla Spans (Recommended — discovers containers, sub-resources & live metrics):**
>    - **Redis** (`db.system = "redis"`): Creates the `Redis` container zone and normalizes keys into logical cache prefixes (e.g., `GET cart:88412` → `cart:*`), complete with latency and error rates.
>    - **MySQL / MariaDB** (`db.system = "mysql"` or `"mariadb"`): Creates the `MySQL` container zone and extracts tables from `db.collection.name`, `db.sql.table`, or SQL statements.
>    - **MongoDB** (`db.system = "mongodb"`): Creates the `MongoDB` container zone and extracts collections from `db.collection.name`.
> 2. **Declarative Compose / K8s YAML (`/api/ingest/compose`, `/api/ingest/k8s`):**
>    - Automatically classifies `redis`/`valkey`/`keydb`, `mysql`/`mariadb`, and `mongo` images into their respective container zones and draws edges from `depends_on` and environment variables.
> 3. **Docker Pull Scraper (`scrape.docker`):**
>    - Automatically detects running Redis, MySQL, and MongoDB containers from their image names and renders them as infrastructure zones.

#### Infrastructure Discovery Matrix

| Infrastructure | Container Zone | Sub-Resources (Tables / Topics / Queues / Caches) | Edges & RED Metrics |
| :--- | :--- | :--- | :--- |
| **PostgreSQL** | OTLP, Compose/K8s, Docker, PG Scraper | PG Scraper (`information_schema`) + OTLP spans | OTLP / Beyla + Compose/K8s |
| **MySQL / MariaDB** | OTLP, Compose/K8s, Docker | OTLP spans (`db.sql.table` / SQL parser) | OTLP / Beyla + Compose/K8s |
| **MongoDB** | OTLP, Compose/K8s, Docker | OTLP spans (`db.collection.name`) | OTLP / Beyla + Compose/K8s |
| **Redis / Valkey** | OTLP, Compose/K8s, Docker | OTLP spans (normalized key prefixes `prefix:*`) | OTLP / Beyla + Compose/K8s |
| **Kafka / Redpanda** | OTLP, Compose/K8s, Docker, Kafka Scraper | Kafka Scraper (all topics) + OTLP spans | OTLP / Beyla + Compose/K8s |
| **RabbitMQ** | OTLP, Compose/K8s, Docker, RMQ Scraper | RabbitMQ Scraper (queues & exchanges) + OTLP spans | OTLP / Beyla + Compose/K8s |

### Checking Scraper Status & Triggering Manual Runs

```bash
# Inspect last run time, errors, and discovered counts for every configured scraper
curl -s http://localhost:8080/api/scrape/status | jq

# Trigger an immediate scrape across all configured targets (requires admin role if auth is enabled)
curl -X POST http://localhost:8080/api/scrape/run
```

---

## Method 4: Code-Level Facts (Iris `facts.json`)

System maps tell you *which* service talks to a database table or Kafka topic; **Code-Level Drill-Down** tells you *where inside the codebase* that dependency lives.

By pushing a lightweight `facts.json` snapshot (conforming to [`contracts/iris-facts.schema.json`](../contracts/iris-facts.schema.json)) from your CI pipeline, double-clicking any service on the AINE map opens its internal architecture: Clean Architecture layers, modules, key types, internal call graph, and exact `resourceBindings` linking DB tables and topics to file paths and symbols.

![Code-level Service Drill-Down showing Clean Architecture modules and resource bindings](./assets/service-drilldown.png)
*Double-clicking a service with an attached Iris `facts.json` snapshot reveals its internal modules, dependency edges, and exact DB/queue code bindings.*

### Pushing a Service Snapshot

Use the service's deterministic ID (`svc:<slug>`, e.g., `svc:order-service`) so AINE attaches the snapshot to the matching node on the Live map:

```bash
curl -X POST "http://localhost:8080/api/services/svc:order-service/snapshot?version=v1.4.2&workspace=default" \
  -H "Content-Type: application/json" \
  --data-binary @./examples/01-ecommerce-outbox/iris-facts-order-service.json
```

You can also inspect the stored snapshot at any time:

```bash
curl -s "http://localhost:8080/api/services/svc:order-service/snapshot?workspace=default" | jq
```

> [!TIP]
> **Matching Service IDs:** If your service appears on the map as `Order Service`, its ID is `svc:order-service` (lowercase, spaces replaced with `-`). You can list all current service IDs with `curl -s http://localhost:8080/api/topology | jq '.services[].id'`.

For the complete schema specification, field reference, and generator guidelines, see **[Iris Code Facts Contract (`docs/IRIS_SDK_CONTRACT.md`)](./IRIS_SDK_CONTRACT.md)**.

---

## Method 5: Manual Modeling on Editable Boards (`Fork to Board` & `Blank Board`)

Some parts of your architecture don't emit OTLP spans and aren't in your `docker-compose.yml` — such as third-party SaaS APIs (Stripe, SendGrid, Twilio), legacy mainframes, or **future `To-Be` services** you are designing for next quarter.

In AINE, the **Live** map is intentionally **read-only** so production truth can never be accidentally dragged, deleted, or corrupted. Whenever you want to design, annotate, or model manually:

1. **Fork to Board (`As-Is → To-Be`):** Click **Fork to Board** in the top bar to copy the current Live topology into an isolated, editable planning board. Add planned services, new Kafka topics, external SaaS nodes, or proposed edges without touching Live.
2. **Blank Board (Greenfield RFCs):** Create an empty board from scratch to sketch a brand-new system before writing code or manifests.
3. **Collaborate & Review:** Move boards through approval states (`Draft → In Review → Approved → Archived`), attach threaded comments directly to nodes and edges, restore previous versions from history, generate read-only share links with TTL, or export to **`PNG (2x)`**, **`SVG`**, and **`Mermaid`**.

![Isolated Planning Board Editor showing As-Is to To-Be modeling and review workflow](./assets/board-editor.png)
*Editable planning boards let teams model `To-Be` changes and external SaaS dependencies safely alongside the read-only Live map.*

---

## How to Verify It Worked

After connecting one or more sources, run these quick checks to confirm data is flowing cleanly:

1. **Verify AINE is healthy:**
   ```bash
   curl -s http://localhost:8080/healthz
   # Expected: {"status":"ok"}
   ```
2. **Verify services, containers, resources, and edges exist in the topology:**
   ```bash
   curl -s "http://localhost:8080/api/topology?workspace=default" | jq '{
     services: (.services | length),
     containers: (.containers | length),
     resources: (.resources | length),
     edges: (.edges | length)
   }'
   ```
3. **Verify pull scrapers ran without errors (if using `aine.yaml`):**
   ```bash
   curl -s http://localhost:8080/api/scrape/status | jq '.[] | {name, kind, lastSuccess, lastError, discoveredResources, discoveredServices}'
   ```
4. **Verify live OTLP telemetry is arriving (if using OTLP / Beyla):**
   ```bash
   curl -s "http://localhost:8080/api/telemetry/summary?workspace=default" | jq
   ```
5. **Open the interactive UI:** Visit `http://localhost:8080`, select your workspace in the top bar, and confirm your services, infrastructure zones, and live edge metrics appear.

---

## Troubleshooting & Common Pitfalls

| Symptom | Likely Cause | How to Fix |
| :--- | :--- | :--- |
| **OTLP spans return `200 OK`, but the map is empty** | 1. Waiting on Batch Aggregator flush (default `3s`).<br/>2. Spans sent to a different workspace.<br/>3. `service.name` is empty and no `k8s.*` resource attributes are set. | Wait 3–5 seconds and refresh. Check `GET /api/topology?workspace=<id>`. Ensure `OTEL_SERVICE_NAME` is set on every instrumented service. |
| **Connection refused on OTLP/gRPC `:4317`** | OTLP/gRPC listener is opt-in and disabled unless configured. | Start AINE with `-grpc-addr :4317`, set `AINE_GRPC_ADDR=:4317`, or add `otlp.grpcAddr: ":4317"` in `aine.yaml`, and expose port `4317` in Docker/K8s. |
| **`401 Unauthorized` or `403 Forbidden` on ingest** | `auth.enabled: true` is configured in `aine.yaml`. | Pass `-H "Authorization: Bearer <token>"` with an `editor` (or `admin`) token scoped to the target workspace. Note that `POST /api/scrape/run` requires `admin`. |
| **Duplicate service nodes (e.g., `order-svc` and `order-service`)** | Different names used across `docker-compose.yml`, `OTEL_SERVICE_NAME`, and Iris `facts.json`. | Align `OTEL_SERVICE_NAME` with your Compose/K8s service name so deterministic IDs (`svc:<name>`) merge into a single node. |
| **PostgreSQL scraper fails to authenticate** | Database requires `scram-sha-256` or SSL-only connections, or user lacks `CONNECT`/`USAGE`. | Grant `CONNECT` and `USAGE ON SCHEMA` to `aine_readonly`. For pure-stdlib PG wire scraping, ensure `md5` or `trust` auth is permitted on the internal network, or use OTLP spans for table discovery. |
| **Docker scraper fails with `permission denied` on `docker.sock`** | AINE's Docker image runs as non-root UID `10001`. | Mount a read-only Docker socket proxy (e.g., `tecnativa/docker-socket-proxy` over HTTP) and point `scrape.docker[].host` to `http://docker-proxy:2375`, or add the container to the host `docker` group. |
| **RabbitMQ scraper returns connection refused** | Configured AMQP port (`5672`) instead of Management HTTP API port (`15672`). | Enable the `rabbitmq_management` plugin and point `managementUrl` to `http://<host>:15672`. |
| **Redis / MySQL / MongoDB container shows up, but no keys/tables inside** | Only Compose/K8s or Docker scraper is connected (no runtime spans yet). | Send OTLP traces (or deploy Grafana Beyla) from services talking to Redis/MySQL/MongoDB — sub-resources are extracted automatically from `db.*` spans. |

---

## Next Steps

- **Deploy to Docker or Kubernetes:** [User & Deployment Guide](./USER_AND_DEPLOY_GUIDE.md)
- **Zero-Code eBPF Setup in Kubernetes:** [Kubernetes & Grafana Beyla Guide](./KUBERNETES_BEYLA.md)
- **Generate Code-Level `facts.json`:** [Iris SDK Contract](./IRIS_SDK_CONTRACT.md)
- **Harden Auth, RBAC, TLS & PostgreSQL HA:** [Security, Privacy & HA Guide](./SECURITY.md)
- **Try 4 Complete Pre-Built Projects:** [Showcase Examples (`examples/README.md`)](../examples/README.md)
