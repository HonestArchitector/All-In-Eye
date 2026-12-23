# Architecture of All In Eye

All In Eye is designed for human maintainability first: small packages, explicit boundaries, zero hidden magic, and clear data contracts.

## High-Level Layers

```
contracts/topology.schema.json    ← Single source of truth for Backend ↔ Web UI
backend/
  cmd/aine/                       ← Main HTTP/OTLP server wiring (config, DI, graceful shutdown)
  cmd/aine-mcp/                   ← Local stdio MCP server for AI coding assistants
  cmd/aine-pr/                    ← PR Architecture Bot CLI (diff & blast radius)
  internal/domain/                ← Pure domain models & validation (zero external imports)
  internal/store/                 ← Storage interface (Repository) + SQLite implementation (PostgreSQL-ready)
  internal/ingest/                ← Independent ingestion adapters:
                                    - normalize.go (high-cardinality key/URL/SQL normalization)
                                    - compose.go   (docker-compose.yml parser for 30-second start)
                                    - otlp.go      (OTLP/HTTP JSON traces -> services, topics, tables, caches)
  internal/api/                   ← Thin HTTP handlers + embedded static Web UI (embed.FS)
web/
  src/api/                        ← Typed HTTP client for backend endpoints
  src/domain/                     ← Topology & Draft types, auto-folding of private resources, Mermaid export
  src/layout/                     ← Deterministic container-grouped layout engine (containers + sub-resources + services)
  src/export/                     ← Pure PNG (2x) and SVG export from the rendered canvas
  src/components/                 ← Small focused React components (TopBar, AtlasCanvas, DraftToolbar, InspectorPanel, ServiceDrilldown)
```

## Dependency Rules

- `internal/domain` imports **only** the Go standard library.
- `internal/ingest` imports `internal/domain` and stdlib/parsers only — it never touches HTTP handlers or SQL directly.
- `internal/store` implements `store.Repository` over SQLite (and later PostgreSQL) — swapping databases touches only `internal/store`.
- `internal/api` contains no SQL and no OTLP parsing; it validates HTTP input and delegates to `ingest` and `store`.
- `web/src/domain` and `web/src/layout` are pure TypeScript functions (zero React/DOM dependencies), making them trivial to unit-test.

## Data Flow

1. **Bootstrap (30s start):** `POST /api/ingest/compose` (or `--compose docker-compose.yml` on startup) parses services, infrastructure containers (`postgres`, `redis`, `kafka`, `rabbitmq`), and `depends_on` / env links.
2. **Live enrichment:** Services (or an OTel Collector) send standard OTLP/HTTP JSON traces to `POST /v1/traces`. `ingest/otlp` extracts concrete resources (`table`, `topic`, `queue`, `cache`) with cardinality normalization.
3. **Code structure snapshots:** `iris-ci` pushes `facts.json` to `POST /api/services/{id}/snapshot`. Double-clicking a service in the UI opens its module architecture without cluttering the system map with raw scores.
4. **Planning (Draft Mode):** Users can create non-destructive change plans (mark edges for removal, add proposed nodes/edges, attach notes), save them in SQLite, and export clean **PNG (2x)**, **SVG**, or **Mermaid** diagrams for RFCs and ADRs.
