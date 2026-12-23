# Example 04 — Polyglot AI / RAG & Streaming Pipeline (RabbitMQ + MongoDB + Live Embed + MCP)

Shows that All In Eye (AINE) works out of the box for modern **AI/ML, RAG, and polyglot streaming architectures**, plus **Live Embed SVG** for docs/wiki and **MCP** for AI coding assistants.

## Stack
- **Services:** `chat-gateway` (Go), `rag-orchestrator` (Python), `embedding-worker` (Python), `stream-ingestor` (Rust), `eval-service` (TypeScript).
- **Infrastructure:** RabbitMQ (`docs.chunk.queue`), MongoDB (`eval_scores`), PostgreSQL `pgvector` (`doc_embeddings`), Redis.

## What AINE Features This Project Covers
1. **Diverse Storage & Queue Containers**: RabbitMQ, MongoDB, PostgreSQL (`pgvector`), and Redis on one map.
2. **LLM Latency & Error Observability**: OTLP traces & logs with slow LLM calls (`1245ms` warning) and `429 LLMQuotaExceeded` in **Error Inbox**.
3. **User Flow**: `RAG Indexing & Question Answering` (`1 -> 2 -> 3 -> 4 -> 5`).
4. **Live Embed SVG**: open `embed-demo.html` in a browser while AINE is running to see a live auto-updating SVG embedded like in Confluence, Notion, or Backstage.
5. **AI Agent MCP Integration**: ready-to-use `mcp-config.example.json` for local `aine-mcp` or Remote MCP (`/api/mcp`).

## Quick Load
```powershell
.\examples\load-examples.ps1 -Project ai
```
