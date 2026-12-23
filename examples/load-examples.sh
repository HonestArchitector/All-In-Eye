#!/usr/bin/env bash
set -euo pipefail

PROJECT="${1:-all}"
BASE_URL="${AINE_URL:-http://localhost:8080}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

post_file() {
  local method="$1" path="$2" ws="$3" file="$4" ctype="${5:-application/json}"
  curl -fsS -X "$method" \
    -H "X-Atlas-Workspace: $ws" \
    -H "Content-Type: $ctype" \
    --data-binary "@$file" \
    "$BASE_URL$path" >/dev/null
}

ensure_ws() {
  local id="$1" name="$2" desc="$3"
  curl -sS -X POST -H "Content-Type: application/json" \
    -d "{\"id\":\"$id\",\"name\":\"$name\",\"description\":\"$desc\"}" \
    "$BASE_URL/api/workspaces" >/dev/null || true
  curl -fsS -X DELETE -H "X-Atlas-Workspace: $id" "$BASE_URL/api/topology" >/dev/null
}

load_ecommerce() {
  local ws="ecommerce-outbox" dir="$ROOT/01-ecommerce-outbox"
  echo "[1/4] Loading Event-Driven E-Commerce into '$ws'..."
  ensure_ws "$ws" "01 · E-Commerce Outbox" "Event-driven microservices with Kafka, PostgreSQL Outbox/Inbox, Redis, OTLP & Iris"
  post_file POST /api/ingest/compose "$ws" "$dir/docker-compose.yml" "application/x-yaml"
  post_file POST /v1/traces "$ws" "$dir/otlp-traces.json"
  post_file POST /v1/logs "$ws" "$dir/otlp-logs.json"
  post_file POST /v1/metrics "$ws" "$dir/otlp-metrics.json"
  post_file POST "/api/services/svc:order-service/snapshot?version=1.0.0" "$ws" "$dir/iris-facts-order-service.json"
  post_file POST "/api/services/svc:payment-service/snapshot?version=1.0.0" "$ws" "$dir/iris-facts-payment-service.json"
  post_file PUT  /api/flows/flow-checkout "$ws" "$dir/user-flow-checkout.json"
  curl -fsS -X POST -H "X-Atlas-Workspace: $ws" -H "Content-Type: application/json" \
    -d '{"label":"v1.0.0 (baseline)"}' "$BASE_URL/api/snapshots" >/dev/null
  post_file POST /api/ingest/compose "$ws" "$dir/docker-compose.v2.yml" "application/x-yaml"
  echo "      Done: $BASE_URL/?workspace=$ws"
}

load_fintech() {
  local ws="fintech-k8s" dir="$ROOT/02-fintech-k8s-cloud"
  echo "[2/4] Loading Multi-Domain FinTech (K8s + Cloud) into '$ws'..."
  ensure_ws "$ws" "02 · FinTech K8s & Cloud" "Multi-domain Kubernetes platform + AWS RDS/MSK/SQS + SEV-1 incident triage"
  post_file POST /api/ingest/k8s "$ws" "$dir/k8s-manifests.yaml" "application/x-yaml"
  post_file POST /api/ingest/cloud "$ws" "$dir/cloud-inventory.json" || echo "      Note: /api/ingest/cloud skipped (Enterprise feature)"
  post_file POST /v1/traces "$ws" "$dir/otlp-incident-traces.json"
  post_file POST /v1/logs "$ws" "$dir/otlp-incident-logs.json"
  echo "      Done: $BASE_URL/?workspace=$ws"
}

load_monolith() {
  local ws="monolith-migration" dir="$ROOT/03-monolith-to-microservices"
  echo "[3/4] Loading Strangler Fig Migration into '$ws'..."
  ensure_ws "$ws" "03 · Monolith Migration" "Strangler Fig planning with Board Editor 2.0 (Fork + Blank), Iris cycles & PR Bot"
  post_file POST /api/ingest/compose "$ws" "$dir/docker-compose.as-is.yml" "application/x-yaml"
  post_file POST "/api/services/svc:shop-monolith/snapshot?version=9.18.3" "$ws" "$dir/iris-facts-monolith.json"
  post_file PUT  /api/drafts/plan-strangler-phase-1 "$ws" "$dir/draft-migration-plan.json"
  post_file PUT  /api/drafts/blank-loyalty-greenfield "$ws" "$dir/draft-blank-greenfield.json"
  echo "      Done: $BASE_URL/?workspace=$ws"
}

load_ai() {
  local ws="ai-streaming" dir="$ROOT/04-ai-data-streaming"
  echo "[4/4] Loading Polyglot AI / RAG & Streaming into '$ws'..."
  ensure_ws "$ws" "04 · AI & Data Streaming" "Polyglot RAG pipeline with RabbitMQ, MongoDB, pgvector, Redis, Live Embed SVG & MCP"
  post_file POST /api/ingest/compose "$ws" "$dir/docker-compose.yml" "application/x-yaml"
  post_file POST /v1/traces "$ws" "$dir/otlp-ai-traces.json"
  post_file POST /v1/logs "$ws" "$dir/otlp-ai-logs.json"
  post_file PUT  /api/flows/flow-rag-pipeline "$ws" "$dir/user-flow-rag.json"
  echo "      Done: $BASE_URL/?workspace=$ws"
}

curl -fsS "$BASE_URL/api/health" >/dev/null || {
  echo "Cannot reach All In Eye at $BASE_URL. Start it first: cd backend && go run ./cmd/aine -addr :8080" >&2
  exit 1
}

case "$PROJECT" in
  all)       load_ecommerce; load_fintech; load_monolith; load_ai ;;
  ecommerce) load_ecommerce ;;
  fintech)   load_fintech ;;
  monolith)  load_monolith ;;
  ai)        load_ai ;;
  *) echo "Usage: $0 [all|ecommerce|fintech|monolith|ai]" >&2; exit 1 ;;
esac

echo "All requested showcase projects loaded successfully!"
