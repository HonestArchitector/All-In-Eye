# Example 03 — Monolith-to-Microservices (Strangler Fig + Board Editor 2.0 + PR Bot)

Demonstrates **architecture planning & governance**: safely planning changes on isolated boards without mutating the Live Map, inspecting internal monolith coupling via Iris, and reviewing PR architecture drift.

## What AINE Features This Project Covers
1. **Isolated Live vs Planning Boards**:
   - **Live Map (`As-Is`)**: `web-storefront`, `admin-portal` -> `shop-monolith` -> `postgres` & `redis`.
   - **Fork Board (`plan-strangler-phase-1`)**: `As-Is -> To-Be` migration plan with added `Kafka`, `billing-service`, `notification-worker`, sticky notes, `in_review` status, and team comments.
   - **Blank Board (`blank-loyalty-greenfield`)**: Greenfield RFC diagram designed from a clean canvas using Board Editor 2.0.
2. **Iris Code Drill-Down**: double-click `shop-monolith` to inspect the circular dependency between `com.shop.orders` and `com.shop.billing` that motivates extraction.
3. **PR Architecture Bot (`aine-pr`)**: compare `docker-compose.as-is.yml` vs `docker-compose.to-be.yml` to produce a Markdown PR review comment.
4. **Board Editor 2.0 Tools**: test Drag-to-Connect ports, Snap-to-Grid + Smart Alignment Guides, Undo/Redo, Pattern Templates (`T`), and Export (`PNG 2x`, `SVG`, `Mermaid`).

## Quick Load
```powershell
# Load workspace `monolith-migration` with live map, Iris snapshot, Fork board & Blank board
.\examples\load-examples.ps1 -Project monolith

# Run PR Architecture Bot offline
cd backend
go run ./cmd/aine-pr -base-compose ..\examples\03-monolith-to-microservices\docker-compose.as-is.yml -compose ..\examples\03-monolith-to-microservices\docker-compose.to-be.yml
```
