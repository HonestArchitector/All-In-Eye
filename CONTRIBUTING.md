# Contributing to All In Eye (AINE)

Thank you for your interest in contributing to **All In Eye (`All-In-Eye-OSS`)**. Bug reports, documentation improvements, test coverage, and Pull Requests are all welcome.

---

## Reporting Bugs & Requesting Features

- **Bug reports:** Open a GitHub Issue with your deployment mode (single binary, Docker Compose, or Kubernetes), AINE version/commit, steps to reproduce, expected vs. actual behavior, and relevant redacted logs (`log/slog` output with secrets and PII stripped).
- **Feature requests:** Open a GitHub Issue describing the real-world engineering problem you are solving, who benefits from it, and any constraints (for example, air-gapped environments, high-volume OTLP ingestion, or Kubernetes RBAC).
- **Focused Pull Requests:** For larger features or architectural changes, please open an issue first to discuss scope and alignment before submitting a large PR.

---

## Local Development & Verification

### Prerequisites

- **Go 1.24** (see [`backend/go.mod`](./backend/go.mod))
- **Node.js 22** and **npm** (matches CI in [`.github/workflows/ci.yml`](./.github/workflows/ci.yml))

### Running Tests & Builds

Before opening a Pull Request, run the backend and frontend checks locally:

```bash
# Backend unit and integration tests
cd backend && go test ./...

# Optional: match CI vet and race checks
cd backend && go vet ./... && go test -race ./...

# Frontend unit tests, type-check, and production bundle build
cd web && npm test && npm run build
```

When submitting a PR, keep changes focused, add or update tests for behavior changes, and avoid unrelated formatting or generated artifact churn.

---

## Contributor License Agreement (CLA) & Developer Certificate of Origin (DCO)

`All-In-Eye-OSS` uses a **dual-licensing Open-Core model**: the open-source repository is distributed under the **GNU Affero General Public License v3.0 (AGPL v3.0)**, while an optional **Commercial Self-Hosted Enterprise** edition is licensed separately under commercial terms. See [`LICENSE`](./LICENSE) and [`docs/LICENSING_FAQ.md`](./docs/LICENSING_FAQ.md) for details.

### Inbound=Outbound CLA (Required Prior to Merge)

Because contributions to this repository may be distributed under both **AGPL v3.0** and **commercial Enterprise licenses**, **all non-trivial external Pull Requests require an inbound=outbound Contributor License Agreement (CLA) prior to merge**. Under the CLA, you retain copyright to your contribution while granting the project maintainer a perpetual, worldwide, royalty-free, irrevocable license to use, modify, and redistribute your contribution under both AGPL v3.0 and commercial license terms.

> [!IMPORTANT]
> Until the automated CLA check bot is active on this repository, maintainers will confirm CLA acceptance directly on the Pull Request thread before merging.

Typo fixes and other trivial documentation edits generally do not require a CLA, though maintainers may ask for confirmation if a change includes substantive code, configuration logic, or design documentation.

### Developer Certificate of Origin (DCO v1.1)

In addition to the CLA, we recommend signing off each commit with `git commit -s` to add a `Signed-off-by` trailer:

```bash
git commit -s -m "fix(ingest): handle empty span attributes cleanly"
```

This adds a line certifying under **DCO v1.1** that you authored the change or otherwise have the right to submit it under the project's license:

```text
Signed-off-by: Your Name <you@example.com>
```

---

## Repository Hygiene & Security

Please keep contributions safe and clean for public distribution:

- **Never commit secrets or credentials:** Do not include API keys, `nat_...` tokens, JWT secrets, database passwords, TLS private keys, or `.env` files in code, tests, screenshots, or documentation.
- **No proprietary Enterprise modules:** Do not submit proprietary Enterprise-only code or modules gated behind `//go:build enterprise` to this public OSS repository.
- **No customer telemetry or PII:** Use synthetic or scrubbed fixtures only. Never commit production OTLP traces/logs, customer hostnames, or unredacted dumps.
- **No local artifacts:** Do not commit local SQLite databases (`*.db`, `*.sqlite`), log files, temporary build binaries, or editor-specific scratch files.
- **Private security vulnerability reporting:** Do **not** open public GitHub Issues for security vulnerabilities or exploit proofs-of-concept. Report security issues privately to the maintainers (via GitHub Private Vulnerability Reporting / Security Advisories on this repository) with reproduction details so a fix can be coordinated before public disclosure.

---

## Related Documentation

- **[`LICENSE`](./LICENSE)** — Official GNU Affero General Public License v3.0 text.
- **[`NOTICE`](./NOTICE)** — Copyright attribution and third-party open-source software notices.
- **[Licensing FAQ & Dual-Licensing Overview](./docs/LICENSING_FAQ.md)** — Practical guide to AGPL v3.0, dual-licensing, and dependency licenses.
- **[InfoSec & Procurement Brief](./docs/INFOSEC_BRIEF.md)** — Data boundaries, outbound posture, best-effort PII scrubbing, and security controls.
