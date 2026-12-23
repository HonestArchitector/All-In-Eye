# Example 01 — Event-Driven E-Commerce (Outbox + Kafka + OTLP + Iris)

**Flagship showcase** for live demos, screenshots, and 30-second product GIFs.

## Architecture
- **Services (polyglot):** `api-gateway` (Go), `order-service` (C#), `payment-service` (Go), `inventory-service` (TypeScript), `notification-service` (Python).
- **Infrastructure:** PostgreSQL (`Transaction Outbox`, `Transaction Inbox`), Kafka (`orders.created`, `payments.settled`), Redis (`session:cart`).

## What AINE Features This Project Covers
1. **Docker Compose Ingestion** (`docker-compose.yml`).
2. **OTLP Observability Hub** (`otlp-traces.json`, `otlp-logs.json`, `otlp-metrics.json`):
   - Successful checkout trace + failing `504 PaymentGatewayTimeout` trace.
   - **Show on Map**: highlight trace path directly on the topology canvas.
   - **Error Inbox**: grouped `PaymentGatewayTimeout` with jump-to-trace.
   - **PII Scrubber**: automatic redaction of email (`alice@example.com`) and Bearer token in logs/spans.
3. **Iris Architecture Drill-Down**: double-click `order-service` or `payment-service` to inspect internal Clean Architecture modules, types, and `resourceBindings`.
4. **User Flow**: step-by-step `Checkout & Order Fulfillment` (`1 -> 2 -> 3 -> 4 -> 5`).
5. **Release Diff & PR Bot**: compare v1 (`docker-compose.yml`) vs v2 (`docker-compose.v2.yml`, which introduces `loyalty-service`).

## Quick Load
```powershell
# Load into dedicated workspace `ecommerce-outbox`
.\examples\load-examples.ps1 -Project ecommerce

# Offline PR Architecture Bot diff (v1 -> v2)
cd backend
go run ./cmd/aine-pr -base-compose ..\examples\01-ecommerce-outbox\docker-compose.yml -compose ..\examples\01-ecommerce-outbox\docker-compose.v2.yml -facts ..\examples\01-ecommerce-outbox\iris-facts-order-service.json -service svc:order-service
```
