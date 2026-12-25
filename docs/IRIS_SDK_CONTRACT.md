# Iris SDK & Code Drill-Down Contract

Runtime telemetry tells you *which* services talk to *which* databases and Kafka topics. Code-level snapshots bridge the final gap: when you double-click a service on the live map, All In Eye opens its **internal layers, modules, types, and exact source-file bindings** to infrastructure resources — without cluttering the system-level map or requiring any runtime dependency inside your application.

All In Eye accepts platform-independent architecture facts from any language or build pipeline (standalone **Iris CLI** zero-SDK scanner, **Iris SDK**, or a custom CI script) through a single JSON Schema contract and deep-link URLs.

---

## 1. End-to-End Integration Flow

```mermaid
flowchart LR
    Repo["Service Repository<br/>(Go · TS · C# · Java · Python · Rust)"] --> Scan["CI Static Analysis<br/>(Iris CLI Zero-SDK, Iris SDK,<br/>or Custom Script)"]
    Scan --> Facts["facts.json<br/>(schemaVersion: 1.0.0)"]
    Facts -->|"POST /api/services/{id}/snapshot"| API["All In Eye API<br/>(Store + Resource Binding Engine)"]
    API --> UI["Service Drill-Down UI<br/>(Double-Click Any Service)"]
    API --> MCP["AI Assistants (aine-mcp)<br/>get_service_architecture"]
    API --> PR["PR Architecture Bot (aine-pr)<br/>File-Level Blast Radius"]
```

![All In Eye Service Architecture Drill-Down](./assets/service-drilldown.png)
*Service Drill-Down view displaying internal layers, modules, dependencies, and direct links from infrastructure resources to source files.*

> [!NOTE]
> Uploading `facts.json` is **completely optional**. If a service has no uploaded snapshot yet, All In Eye remains 100% functional and displays its Service Catalog metadata (repository, runbook, dashboard, on-call, and connected resources).

---

## 2. Schema Reference (`contracts/iris-facts.schema.json`)

Full JSON Schema: [`contracts/iris-facts.schema.json`](../contracts/iris-facts.schema.json) (`schemaVersion: "1.0.0"`).

| Field | Required | Type | Description |
| :--- | :--- | :--- | :--- |
| `schemaVersion` | **Yes** | `string` | Must be `"1.0.0"`. |
| `language` | No | `string` | Primary language (e.g., `go`, `csharp`, `typescript`, `java`, `python`, `rust`). |
| `modules` | **Yes** | `array` | Logical packages or modules inside the service (`id` required; optional `layer`, `files`, `loc`). |
| `edges` | No | `array` | Directed dependencies between modules (`from`, `to` required; optional `kind`, e.g., `import`, `publish`, `query`). |
| `types` | No | `array` | Fine-grained types for **Modules + Types** drill-down (`id`, `name`, `moduleId` required; optional `kind`: `struct`, `interface`, `class`, `record`, `func`, `type`). |
| `typeEdges` | No | `array` | Directed dependencies between `types` (`from`, `to` required; optional `kind`). |
| `resourceBindings` | No | `array` | Explicit links from infrastructure resources (topics, queues, tables, cache prefixes) to internal modules and source files (`resourceName`, `moduleId` required; optional `resourceId`, `filePath`, `symbol`, `operation`). |

---

## 3. Uploading Service Architecture (`facts.json`)

**Endpoint:**
```http
POST /api/services/{serviceId}/snapshot
Content-Type: application/json
```

> [!TIP]
> The endpoint accepts either a **wrapped envelope** (`{"version": "v1.4.2", "language": "go", "facts": { ... }}`) or a **raw `facts.json` document** directly (with optional `?version=v1.4.2` query parameter). Service IDs follow the slug format `svc:<service-name>` (e.g., `svc:order-service`).

### Annotated Example Payload

```json
{
  "version": "v1.4.2",
  "language": "go",
  "facts": {
    "schemaVersion": "1.0.0",
    "language": "go",
    "modules": [
      { "id": "internal/api", "layer": "api", "files": 4, "loc": 420 },
      { "id": "internal/orders", "layer": "domain", "files": 6, "loc": 680 },
      { "id": "internal/kafka", "layer": "infrastructure", "files": 2, "loc": 190 }
    ],
    "edges": [
      { "from": "internal/api", "to": "internal/orders", "kind": "import" },
      { "from": "internal/orders", "to": "internal/kafka", "kind": "publish" }
    ],
    "types": [
      { "id": "OrderHandler", "name": "OrderHandler", "kind": "struct", "moduleId": "internal/api" },
      { "id": "OrderService", "name": "OrderService", "kind": "struct", "moduleId": "internal/orders" },
      { "id": "OrderPublisher", "name": "OrderPublisher", "kind": "interface", "moduleId": "internal/kafka" }
    ],
    "typeEdges": [
      { "from": "OrderHandler", "to": "OrderService", "kind": "calls" },
      { "from": "OrderService", "to": "OrderPublisher", "kind": "uses" }
    ],
    "resourceBindings": [
      {
        "resourceName": "Order 1",
        "moduleId": "internal/kafka",
        "filePath": "internal/kafka/producer.go:42",
        "symbol": "PublishOrderCreated",
        "operation": "publish"
      }
    ]
  }
}
```

### Upload & Verify

```bash
# 1. Upload the snapshot from CI
curl -sf -X POST "http://localhost:8080/api/services/svc:service-a/snapshot" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $AINE_TOKEN" \
  --data-binary @snapshot.json

# 2. Verify the snapshot was stored
curl -sf "http://localhost:8080/api/services/svc:service-a/snapshot"

# 3. Verify resource-to-code bindings resolved against the live topology
curl -sf "http://localhost:8080/api/bindings"
```

**What you should see:**
- `POST /api/services/svc:service-a/snapshot` returns `200 OK` with `{"serviceId":"svc:service-a","version":"v1.4.2"}`.
- `GET /api/bindings` links `"Order 1"` directly to `internal/kafka/producer.go:42` (`PublishOrderCreated`).
- Double-clicking `Service A` in the Web UI opens the interactive **Service Drill-Down** view.

---

## 4. Release Snapshots & Topology Diff (CI/CD)

To track architectural drift across releases, record a named topology snapshot whenever you tag or deploy a release:

```bash
curl -sf -X POST http://localhost:8080/api/snapshots \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $AINE_TOKEN" \
  -d '{"label": "v1.4.2"}'
```

Compare any two saved releases — or compare a baseline release against the current live topology (`to=live`):

```bash
curl -sf "http://localhost:8080/api/diff?from=snap-20260101120000&to=live"
```

The returned `TopologyDiff` lists added/removed services, containers, resources, and edges — the same engine that powers the **PR Architecture Bot** (`cmd/aine-pr`).

---

## 5. Deep-Link URLs into All In Eye

IDE plugins, CI comments, Slack alerts, and Iris reports can link engineers directly to the exact context they need:

| Goal | URL Pattern |
| :--- | :--- |
| Select a service on the live system map | `http://localhost:8080/?service=svc:service-a` |
| Open Service Drill-Down and highlight a specific module | `http://localhost:8080/?service=svc:service-a&view=architecture&module=internal/kafka` |
| Focus the system map on one service or resource neighborhood | `http://localhost:8080/?focus=svc:service-b` |

---

## 6. Local MCP Server for AI Coding Assistants (`aine-mcp`)

`aine-mcp` exposes your live architecture topology, blast radius, findings, code drill-down, and release diffs to AI coding assistants (Cursor, Claude Desktop, Windsurf, Cline) over local **stdio JSON-RPC** — keeping all data inside your local environment.

### Build the Binary

```bash
cd backend
go build -o aine-mcp ./cmd/aine-mcp
```

### Configure Your AI Client

**Option A: Connect to a running All In Eye HTTP API (recommended for Docker / Kubernetes port-forward):**
```json
{
  "mcpServers": {
    "aine": {
      "command": "/path/to/aine-mcp",
      "args": ["-url", "http://localhost:8080"]
    }
  }
}
```

**Option B: Read directly from SQLite or PostgreSQL (no running HTTP server required):**
```json
{
  "mcpServers": {
    "aine": {
      "command": "/path/to/aine-mcp",
      "args": ["-db", "/path/to/aine.db"]
    }
  }
}
```
*(You can also pass a PostgreSQL DSN via `-db "postgres://..."` or the `AINE_DB` / `AINE_URL` environment variables.)*

### Available MCP Tools (Strictly Factual, Zero Subjective Scores)

| Tool | What It Returns |
| :--- | :--- |
| `get_topology_summary` | Services, infrastructure containers, resources (tables, topics, queues, caches), and directed edges. |
| `get_blast_radius` | Upstream and downstream cross-service blast radius for a given `serviceId` or service name. |
| `get_findings` | Objective cross-service heuristics (`shared_db_table`, `orphan_resource`, `distributed_cycle`, `high_blast_radius`) with evidence and confidence. |
| `get_service_architecture` | Internal `facts.json` modules, types, and `resourceBindings` for a specific service. |
| `compare_releases` | Lists saved release snapshots or computes a release-to-release `TopologyDiff`. |

---

## 7. Common Pitfalls & Troubleshooting

| Issue | Cause | Fix |
| :--- | :--- | :--- |
| Snapshot uploaded, but double-clicking the service shows "No snapshot" | `serviceId` in the POST URL does not match the service's ID on the map. | Check `GET /api/topology` to confirm the exact `id` (usually `svc:<lowercase-slug>`). |
| `resourceBindings` don't highlight a resource on the map | `resourceName` does not match the discovered table/topic/cache name. | Match `resourceName` to the resource's `name` field in `GET /api/topology` (or provide the exact `resourceId`). |
| `400 Bad Request` on snapshot upload | Malformed JSON or payload exceeds the 10 MiB request limit. | Validate against `contracts/iris-facts.schema.json` and ensure `modules` is non-empty valid JSON. |
| `aine-mcp` fails to connect in AI client | Diagnostics written to stdout or wrong `-url`/`-db` path. | Use absolute paths in MCP config; `aine-mcp` automatically writes logs to `stderr` so `stdout` stays clean JSON-RPC. |

---

## Related Documentation

- **[User & Deployment Guide](./USER_AND_DEPLOY_GUIDE.md)** — Full UI walkthrough and deployment tiers.
- **[Connecting Services](./CONNECTING_SERVICES.md)** — Populate runtime topology via OTLP, Beyla, Compose, or scrapers.
- **[Architecture Overview](../ARCHITECTURE.md)** — How snapshots and resource bindings fit into the backend domain layer.
