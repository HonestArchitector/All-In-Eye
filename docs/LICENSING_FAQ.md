# All In Eye (AINE) — Licensing FAQ & Dual-Licensing Overview

**All In Eye (`All-In-Eye-OSS`)** is licensed under the **GNU Affero General Public License v3.0 (AGPL v3.0)**, with an optional **Commercial Self-Hosted Enterprise License** available for organizations that need non-copyleft terms or enterprise governance features.

This guide gives engineering, security, legal, and procurement teams a practical, plain-English overview of what AGPL v3.0 permits, when network copyleft (§13) applies, and how third-party dependencies are licensed.

> [!NOTE]
> This FAQ is provided for informational clarity only and is **not legal advice**. In the event of any conflict, the official text in [`LICENSE`](../LICENSE) governs.

---

## Quick Scenario Matrix

| Scenario | Covered by AGPL v3.0? | Source-Disclosure / Commercial License Needed? |
| :--- | :--- | :--- |
| **Unmodified internal self-hosting** (Docker / Kubernetes / single binary) | Allowed freely | **No** — running an unmodified instance internally creates no obligation to release source code. |
| **Sending OTLP traces/logs, Grafana Beyla spans, Compose/K8s YAML, or `facts.json`** | Allowed freely | **No** — runtime telemetry, manifests, and static analysis snapshots are data inputs, not derivative works. |
| **Internal UI viewing & collaboration on planning boards** | Allowed freely | **No** — accessing the web UI of an unmodified instance triggers no copyleft obligation on your apps. |
| **Exporting PNG/SVG/Mermaid diagrams, `aine-pr` diffs, or `aine-mcp` responses** | Allowed freely | **No** — exported diagrams, CI reports, and MCP query outputs are outputs of running the tool (AGPL §2). |
| **Configuring via `aine.yaml`, Helm values, env vars, or reverse-proxy SSO** | Allowed freely | **No** — standard configuration and external authentication proxies do not modify AINE's source code. |
| **Modifying AINE strictly for internal use** | Allowed under AGPL | **Nuanced** — private execution alone is permitted (§2), though some legal teams read §13 conservatively when remote users, contractors, or subsidiaries connect. A Commercial License removes this ambiguity. |
| **Modifying AINE and offering it as SaaS or an external network service** | AGPL §13 applies | **Yes** — you must make the Corresponding Source of your modified version available to all interacting network users, *or* obtain a Commercial License. |
| **Redistributing AINE binaries** (unmodified or modified) | AGPL §4–§6 apply | **Yes** — recipients must receive the AGPL v3.0 license text, notices, and access to Corresponding Source under AGPL terms. |
| **Offering unmodified AINE as a hosted SaaS** | AGPL v3.0 applies | **Unmodified source only** — no proprietary modifications exist to disclose, though you must preserve license/copyright notices and offer the exact Corresponding Source under AGPL v3.0. |
| **Embedding proprietary plugins or code directly into AINE** | Derivative work | **Yes** — combined/linked code becomes subject to AGPL v3.0 when distributed or exposed over a network, unless licensed commercially. |
| **Using Self-Hosted Enterprise features** | Separate license | **Yes** — Enterprise features require a Commercial Self-Hosted Enterprise agreement. |

---

## Decision Flow

```mermaid
flowchart TD
    Start["How do you use All In Eye?"] --> Mod{"Do you modify AINE's<br/>source code or embed<br/>proprietary code in it?"}
    Mod -->|"No (unmodified release)"| Redist{"Do you redistribute<br/>binaries or build a<br/>commercial Enterprise stack?"}
    Redist -->|"No — internal use & data inputs/outputs"| Free["OSS AGPL v3.0<br/>No copyleft obligation on your apps or data"]
    Redist -->|"Redistribute binaries"| Notices["Keep notices & provide<br/>AGPL v3.0 Corresponding Source (§4–§6)"]
    Redist -->|"Need Enterprise features or non-AGPL terms"| Comm["Commercial Self-Hosted<br/>Enterprise License"]

    Mod -->|"Yes (modified build)"| Net{"Do external users, customers,<br/>or other legal entities<br/>interact over a network?"}
    Net -->|"Yes"| Choice{"Choose compliance path"}
    Choice -->|"Open-source modifications"| AGPL13["Provide Corresponding Source<br/>to network users (AGPL §13)"]
    Choice -->|"Keep modifications private"| Comm
    Net -->|"Strictly single-entity internal"| Legal["Check internal legal policy<br/>(AGPL §2 vs. conservative §13 reading)"]
```

---

## Frequently Asked Questions

### 1. What license governs `All-In-Eye-OSS`?

The open-source repository (`All-In-Eye-OSS`) is licensed under the **GNU Affero General Public License v3.0 (AGPL v3.0)**, included verbatim in [`LICENSE`](../LICENSE). As outlined in [`README.md`](../README.md), All In Eye follows a transparent **dual-licensing Open-Core model**: the OSS Core is free to self-host under AGPL v3.0, while optional **Self-Hosted Enterprise** editions are licensed commercially without AGPL copyleft obligations.

### 2. Does internal self-hosting require open-sourcing our own microservices?

**No.** Your proprietary microservices remain completely unaffected. They communicate with All In Eye exclusively over standard network protocols and data formats (HTTP, gRPC/OTLP, SQL read-only scrapers, Kafka/RabbitMQ metadata, Docker/Kubernetes APIs). Simply running All In Eye on your network to map or observe your applications never subjects those applications to AGPL v3.0.

### 3. Does sending OTLP, Beyla, Compose/K8s YAML, or `facts.json` trigger AGPL?

**No.** OpenTelemetry traces/logs/metrics, Grafana Beyla eBPF spans, `docker-compose.yml` files, Kubernetes manifests, and Iris `facts.json` code snapshots are **data inputs** processed by All In Eye. Sending your organization's telemetry or manifests into AINE does not turn your source code, infrastructure configs, or telemetry pipelines into works based on AINE.

### 4. Are exported PNG/SVG/Mermaid diagrams, `aine-pr` diffs, and `aine-mcp` responses covered?

**No.** Under AGPL v3.0 §2, the output generated by running a covered program is only covered by the license if the output itself constitutes a covered work. Diagrams exported as **PNG**, **SVG**, or **Mermaid**, Pull Request diff reports produced by **`aine-pr`**, and topology/blast-radius JSON responses returned by **`aine-mcp`** contain your own system data — you may freely commit, publish, or share them without AGPL obligations.

### 5. What triggers AGPL §13 remote network interaction vs. what does NOT?

AGPL v3.0 **§13** requires that if you **modify** the Program and let users interact with that **modified** version remotely through a computer network, you must prominently offer those users access to the **Corresponding Source** of the modified version.

- **Triggers §13:** Modifying AINE's Go backend or React UI (or linking proprietary Go/JS modules into it) and exposing that modified server to remote users over a network.
- **Does NOT trigger §13:**
  - Running an **unmodified** official release of AINE internally or behind your VPN/SSO proxy.
  - Configuring AINE through `aine.yaml`, environment variables, Kubernetes Secrets, or Helm chart values.
  - Using built-in sharing features (read-only board share links, `/?embed=1` iframes, or `GET /api/embed/svg`) on an **unmodified** release.
  - Connecting external SSO proxies (`oauth2-proxy`, Keycloak, Pomerium, Authelia) in front of AINE over HTTP.

### 6. What if we modify AINE strictly for internal use?

Under AGPL v3.0 §2, you are permitted to make and run a modified version privately on your own computers without propagating it. However, because AGPL §13 applies when users interact remotely with a modified server, corporate legal teams sometimes take a **conservative reading** when contractors, affiliated subsidiaries, remote workers across separate legal entities, or external partners access a modified internal tool.

If you plan to maintain private patches or internal plugins and want zero ambiguity for legal or M&A diligence, a **Commercial License** eliminates AGPL copyleft obligations entirely.

### 7. Can we offer AINE as a hosted SaaS product?

- **Unmodified hosted SaaS:** You may host an unmodified release of `All-In-Eye-OSS` under AGPL v3.0 provided you retain copyright/license notices and make the unmodified Corresponding Source available under AGPL v3.0.
- **Modified hosted SaaS:** If you modify AINE and operate it as a hosted service for third parties, **AGPL §13** requires you to offer the Corresponding Source of your modified version to every user interacting with it over the network under AGPL v3.0. If you want to keep modifications proprietary, you must obtain a **Commercial License**.
- **Enterprise features:** Any Self-Hosted Enterprise functionality requires a commercial agreement regardless of whether the deployment is internal or hosted.

### 8. OSS Core (AGPL v3.0) vs. Self-Hosted Enterprise (Commercial License)

The table below reflects the exact edition boundary implemented via Go build tags (`//go:build !enterprise` vs. `//go:build enterprise`), matching [`README.md`](../README.md) and [`ARCHITECTURE.md`](../ARCHITECTURE.md):

| Capability | OSS Core (`All-In-Eye-OSS`) | Self-Hosted Enterprise |
| :--- | :--- | :--- |
| **License** | **GNU AGPL v3.0** | **Commercial License** (no AGPL copyleft) |
| **Core Topology & Map** (SVG UI, containers, folding, LOD, Light/Dark) | Included | Included |
| **Ingestion** (OTLP HTTP/gRPC, Grafana Beyla, Compose/K8s YAML, `facts.json`) | Included | Included |
| **Pure-Go Pull Scrapers** (Kafka, RabbitMQ, PostgreSQL, Docker, K8s) | Included | Included |
| **Observability Hub, Findings, Release Diff & Workspace Change Feed, User Flows & Planning Boards** | Included | Included |
| **Automation & Sharing** (`aine-pr`, stdio `aine-mcp`, SVG/PNG/Mermaid, webhooks & weekly drift digest) | Included | Included |
| **Security & HA** (RBAC, Local Auth for small teams, SHA-256 API tokens, HS256 JWT, Proxy SSO, Audit Log, Postgres HA) | Included | Included |
| **Native OIDC JWKS (`RS256`/`ES256`) & SAML** | — | Included |
| **SSO-Only / MFA Policies** | — | Included |
| **SCIM 2.0 Directory Provisioning** | — | Included |
| **PostgreSQL Row-Level Security (RLS)** | — | Included |
| **SIEM Audit Export** | — | Included |
| **Multi-Cluster Federation** | — | Included |
| **Cloud Managed Scrapers (AWS / GCP / Azure)** | — | Included |
| **Remote HTTP/SSE MCP Server** | — | Included |
| **Offline Ed25519 Licensing (zero phone-home)** | — | Included |
| **Air-Gapped Deployment Bundle & Iris SDK Integration** | — | Included |
| **Commercial SLA Support** | Community | Included |

### 9. Our company has an "AGPL banned" procurement policy — what are our options?

Many enterprises adopt blanket "no AGPL" rules to prevent accidental copyleft contamination inside customer-facing products. In practice, you have two straightforward paths:

1. **Unmodified internal developer-tool exception:** Legal/procurement teams commonly approve *unmodified* AGPL server tools deployed internally for engineering visibility (with no custom patches, no redistribution, and no embedding in shipped products), especially after reviewing this FAQ and the [`INFOSEC_BRIEF.md`](./INFOSEC_BRIEF.md).
2. **Commercial Self-Hosted Enterprise License:** If your policy strictly forbids AGPL software of any kind — or if you require enterprise indemnification, non-copyleft terms, or compliance features (native OIDC, SCIM 2.0, PostgreSQL RLS, air-gapped bundle, SLA) — contact the maintainers for a Commercial License.

### 10. Third-Party Dependency License Summary

The `All-In-Eye-OSS` dependency tree contains **zero GPL, AGPL, LGPL, SSPL, or Non-Commercial (NC) dependencies**. Verified directly from [`backend/go.mod`](../backend/go.mod) and [`web/package.json`](../web/package.json):

| Scope | Package(s) | License | Compliance Notes |
| :--- | :--- | :--- | :--- |
| **Backend — Direct runtime** | `gopkg.in/yaml.v3` | MIT / Apache-2.0 | Permissive; preserve notice. |
| **Backend — Direct runtime** | `modernc.org/sqlite` | BSD-3-Clause (embedded SQLite: Public Domain) | Pure-Go SQLite; permissive. |
| **Backend — Indirect runtime** | `github.com/lib/pq`, `github.com/google/uuid`, `golang.org/x/sys`, `github.com/dustin/go-humanize`, `github.com/mattn/go-isatty`, `ncruces/go-strftime`, `remyoudompheng/bigfft`, `modernc.org/libc`, `modernc.org/mathutil`, `modernc.org/memory` | MIT / BSD-3-Clause | Permissive; preserve notices. |
| **Frontend — Direct runtime** | `react`, `react-dom` | MIT | Permissive; bundled into static UI. |
| **Frontend — Direct runtime** | `@fontsource/inter`, `@fontsource/jetbrains-mono` | SIL OFL-1.1 | Self-hosted fonts embedded in binary (zero external Google Fonts requests). Safe to bundle with notices; do not resell font files standalone. |
| **Frontend — Dev / build only** | TypeScript (`typescript`), Vite (`vite`), `@vitejs/plugin-react`, `@types/*`, and transitive build tools | MIT, Apache-2.0, BSD-3-Clause, ISC, CC-BY-4.0 (`caniuse-lite` build-time database only) | Not executed at runtime in production. |

### 11. Legal Disclaimer

This document summarizes how All In Eye is licensed and how common engineering and procurement scenarios relate to AGPL v3.0. It does **not** constitute legal advice and does not create an attorney-client relationship. Always consult your own legal counsel regarding your organization's specific deployment, modification, or distribution plans. In case of any discrepancy, the full text of [`LICENSE`](../LICENSE) (or your executed Commercial Enterprise agreement) takes precedence.

---

## Related Documentation

- **[`LICENSE`](../LICENSE)** — Official GNU Affero General Public License v3.0 text.
- **[`README.md`](../README.md)** — Product overview, quick start, and Open-Core positioning.
- **[InfoSec & Procurement Brief](./INFOSEC_BRIEF.md)** — 1-page CISO/security summary of data boundaries, outbound posture, PII scrubbing, and hardening.
- **[Security, Privacy & HA Guide](./SECURITY.md)** — Full technical guide to RBAC, reverse-proxy SSO, rate limiting, audit logs, and HA.
- **[Architecture Overview](../ARCHITECTURE.md)** — Internal Go/React boundaries and OSS vs. Enterprise build-tag isolation.
