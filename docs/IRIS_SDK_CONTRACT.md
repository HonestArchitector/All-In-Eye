# Iris SDK ↔ All In Eye Integration Contract

All In Eye accepts platform-independent architecture facts from any language or build pipeline (future standalone **Iris Library / SDK**, CI jobs, or custom static analyzers) using a single JSON contract and deep-link URLs.

## 1. Uploading Service Architecture (`facts.json`)

Schema: [`contracts/iris-facts.schema.json`](../contracts/iris-facts.schema.json) (`schemaVersion: "1.0.0"`).

Endpoint:
```http
POST /api/services/{serviceId}/snapshot
Content-Type: application/json
```

Example payload:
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

## 2. Recording Release Snapshots & Topology Diff (CI/CD)

To track architectural drift between releases, call the snapshot endpoint at release time:
```bash
curl -X POST http://localhost:8080/api/snapshots \
  -H "Content-Type: application/json" \
  -d '{"label": "v1.4.2"}'
```

Compare any two releases (or a release against the live topology):
```bash
curl "http://localhost:8080/api/diff?from=snap-...&to=live"
```

## 3. Deep-Link URLs into All In Eye

Any IDE plugin, PR bot, or Iris SDK report can link directly into a service, subsystem focus, or internal module:

- Select a service on the system map:
  `http://localhost:8080/?service=svc:service-a`
- Open a service's internal architecture drill-down and highlight a specific module:
  `http://localhost:8080/?service=svc:service-a&view=architecture&module=internal/kafka`
- Open the system map focused on a service or resource subsystem:
  `http://localhost:8080/?focus=svc:service-b`

## 4. AINE MCP Server for AI Agents (`aine-mcp`)

Build the MCP server binary:
```bash
cd backend
go build -o aine-mcp ./cmd/aine-mcp
```

Run against a live All In Eye instance (recommended for Docker):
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

Or read directly from SQLite:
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

Available MCP tools (strictly factual, zero value verdicts):
- `get_topology_summary` — services, infrastructure containers, resources, and edges.
- `get_blast_radius` — cross-service blast radius for a given `serviceId` or service name.
- `get_findings` — cross-service architectural heuristics (`shared_db_table`, `orphan_resource`, `distributed_cycle`, `high_blast_radius`) with evidence and confidence.
- `get_service_architecture` — internal `facts.json` modules/types + `resourceBindings` for a service.
- `compare_releases` — list saved release snapshots or compute a release-to-release `TopologyDiff`.
