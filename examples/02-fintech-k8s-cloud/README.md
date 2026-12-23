# Example 02 — Multi-Domain FinTech Platform (Kubernetes + AWS Cloud)

Demonstrates **enterprise-scale visibility**: multiple business domains, Service Catalog metadata, AWS managed infrastructure, and **SEV-1 Incident Blast Radius** triage.

## Domains & Services
- **payments:** `transfer-gateway` (Tier-0), `card-processor` (Tier-0), `redis-cluster`.
- **risk-fraud:** `fraud-engine` (Tier-0), `compliance-aml` (Tier-1).
- **core-banking:** `ledger-core` (Tier-0), `settlement-worker` (Tier-1).
- **analytics:** `regulatory-reporting` (Tier-2).
- **AWS Managed Cloud:** RDS (`ledger-entries-db`), MSK (`ledger.transactions.v1`), SQS (`aml-manual-review-queue`).

## What AINE Features This Project Covers
1. **Kubernetes YAML Ingestion** (`POST /api/ingest/k8s` with `k8s-manifests.yaml`).
2. **Cloud Managed Inventory** (`POST /api/ingest/cloud` with `cloud-inventory.json`).
3. **Domains & Level of Detail (LOD)**: filter or group by `payments`, `risk-fraud`, `core-banking`, `analytics`.
4. **Service Catalog**: click any service to inspect `Owner`, `Tier`, `Description`, `OnCall`, and one-click deep-links to **Grafana**, **Runbook**, and **Git Repo**.
5. **Blast Radius & Incident Triage**: select `fraud-engine` or `ledger-core` to see upstream/downstream impact, then open **Observability Hub → Errors / Traces** to inspect the `MLFeatureStoreTimeout` incident.
6. **Production Hardening Config** (`aine.yaml` with CORS, Rate Limiting, Retention TTL, Webhooks).

## Quick Load
```powershell
.\examples\load-examples.ps1 -Project fintech
```
