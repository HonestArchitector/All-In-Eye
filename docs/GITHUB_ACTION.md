# GitHub Action — PR Architecture Impact (`aine-pr`)

Review structural changes on every Pull Request before they reach production. The official All In Eye GitHub Action (`HonestArchitector/All-In-Eye@v1`) runs `aine-pr` against your Docker Compose and Kubernetes YAML manifests and posts a single, self-updating PR comment containing:

- A **Mermaid architectural diff diagram** highlighting added, removed, and impacted nodes and edges
- A **2-hop blast radius table** with impact paths across services, tables, topics, and caches
- **Affected teams** enriched from manifest labels, Backstage `catalog-info.yaml`, and `CODEOWNERS`
- **Newly introduced structural findings** (shared database tables, orphan resources, distributed cycles, high blast radius)
- An optional **CI quality gate** (`fail-on-findings`) that fails with exit code `2` when new findings match your threshold

The action works **100% offline** by diffing against the PR's git base branch, or **connected** to a live All In Eye server to compare against production topology and link straight to the interactive map.

```mermaid
flowchart LR
    subgraph PR["Pull Request Event"]
        Head["PR Branch Manifests<br/>(Compose / K8s YAML)"]
        Meta["Ownership Metadata<br/>(catalog-info.yaml / CODEOWNERS)"]
        Facts["Optional Iris facts.json"]
    end

    subgraph Base["Baseline Source (choose one)"]
        GitBase["Offline Git Base Ref<br/>(fetch-depth: 0)"]
        LiveAPI["Live AINE Server<br/>(GET /api/topology)"]
    end

    subgraph Action["All In Eye Action (aine-pr)"]
        Diff["Topology Diff +<br/>2-Hop Blast Radius"]
        Findings["New Heuristic Findings<br/>& Quality Gate"]
        Render["Sanitized Markdown +<br/>Mermaid Renderer"]
    end

    subgraph Output["Outputs"]
        Comment["PR Comment (Upserted)<br/>via aine-pr-bot marker"]
        GHOut["9 Step Outputs +<br/>aine-pr-report.md"]
        Exit["Exit Code<br/>0 pass / 1 error / 2 gate"]
    end

    Head --> Diff
    GitBase --> Diff
    LiveAPI --> Diff
    Meta --> Diff
    Facts --> Diff
    Diff --> Findings
    Findings --> Render
    Render --> Comment
    Findings --> GHOut
    Findings --> Exit
```

---

## 5-Line Quickstart

Create `.github/workflows/architecture-impact.yml` in your repository. No AINE server is required — the action auto-detects `docker-compose.yml` / `docker-compose.yaml`, `deploy/k8s` / `k8s`, `.github/CODEOWNERS` / `CODEOWNERS` / `docs/CODEOWNERS`, and `catalog-info.yaml` when omitted.

```yaml
name: Architecture Impact

on:
  pull_request:

permissions:
  contents: read
  pull-requests: write

jobs:
  aine-pr:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: HonestArchitector/All-In-Eye@v1
```

> [!TIP]
> **Keep CI fast with path filters:** In large monorepos, add a `paths:` filter (for example `docker-compose*.yml`, `deploy/k8s/**`, `k8s/**`, `.github/CODEOWNERS`, `catalog-info.yaml`) under `on.pull_request`, and set `concurrency` with `cancel-in-progress: true` so rapid pushes supersede older runs. See this repository's own workflow in [`.github/workflows/aine-pr-bot.yml`](../.github/workflows/aine-pr-bot.yml) for a full example.

> [!IMPORTANT]
> **`fetch-depth: 0` matters for offline diffs:** The default shallow checkout (`fetch-depth: 1`) does not contain the base branch commit. Without it, the action logs a warning and falls back to an empty baseline, causing every service in your manifests to appear as newly added.

---

## Example PR Comment

When structural changes are detected, `aine-pr` posts a single Markdown comment tagged with `<!-- aine-pr-bot -->` and updates it in place on subsequent commits instead of spamming the conversation thread. Below is the exact structure produced by `RenderPRMarkdown`:

<!-- aine-pr-bot -->
## All In Eye — Architectural Impact Report

| Category | Added | Removed |
| :--- | :---: | :---: |
| Services | +1 | -0 |
| Resources (Tables / Topics / Caches) | +0 | -0 |
| Dependencies (Edges) | +1 | -0 |

**Blast Radius (2-hop):** 2 service(s) · **Affected Teams:** `@commerce`, `@finance`

<details open><summary>Architectural Diff Diagram</summary>

```mermaid
flowchart LR
  classDef added fill:#dcfce7,stroke:#16a34a,color:#14532d,stroke-width:2px
  classDef removed fill:#fee2e2,stroke:#dc2626,color:#7f1d1d,stroke-dasharray: 5 3
  classDef impacted fill:#fef3c7,stroke:#d97706,color:#78350f,stroke-width:1.5px
  classDef context fill:#f1f5f9,stroke:#64748b,color:#0f172a
  n0["billing"]:::added
  n1["orders_tbl"]:::impacted
  n2["orders"]:::impacted
  n0 -->|"+ db"| n1
  n2 --> n1
```

</details>

### Services
- **Added:** `billing` (owner: `@finance`, domain: `finance`)

### Dependencies
- **Added:** `billing` → `orders_tbl` (db)

### Blast Radius (up to 2 hops)
| Service | Owner / Team | Hops | Impact Path |
| :--- | :--- | :---: | :--- |
| `billing` | `@finance` | 0 | orders_tbl, service added |
| `orders` | `@commerce` | 1 | orders_tbl |

Affected resources (tables / topics / caches):
- **touched** `orders_tbl` (table in PostgreSQL) — `billing`, `orders`

### New Architectural Facts (Findings)
- **Shared Database Table: orders_tbl** (`shared_db_table`, 92% high): 2 services (billing, orders) write to table "orders_tbl" in PostgreSQL.

[Open Interactive Map in All In Eye](https://aine.internal/?view=map)

When `facts` (Iris `facts.json`) is supplied and matches changed services or resources, the report also appends a **Code-Level Resource Bindings (Iris SDK)** table (`| Service | Resource | Module | File | Operation |`) directly above the UI deep-link.

> [!NOTE]
> **Size caps keep comments readable:** Mermaid diagrams are capped at **36 nodes** and **60 edges** (with a truncation notice when exceeded). The full Markdown report is capped at **60,000 bytes**, cleanly closing open code fences and `<details>` blocks. Run `aine-pr -json` locally to inspect the untruncated report.

---

## Inputs Reference

All 16 inputs defined in [`action.yml`](../action.yml) are optional.

| Input | Default | Required | Description & Behavior |
| :--- | :--- | :---: | :--- |
| `compose-files` | `""` | No | Comma-separated path(s) or directory of Docker Compose YAML files. When **both** `compose-files` and `k8s-paths` are empty, the action auto-detects `docker-compose.yml` (else `docker-compose.yaml`). |
| `k8s-paths` | `""` | No | Comma-separated path(s) or directory of Kubernetes YAML manifests. Directories are expanded recursively (up to depth 16, `.yaml`/`.yml` only, capped at 200 files). When **both** `compose-files` and `k8s-paths` are empty, auto-detects `deploy/k8s` (else `k8s`). |
| `codeowners` | `""` | No | Path to a `CODEOWNERS` file for team ownership enrichment. If empty, auto-detects the first existing file among `.github/CODEOWNERS`, `CODEOWNERS`, and `docs/CODEOWNERS`. |
| `catalog` | `""` | No | Comma-separated Backstage `catalog-info.yaml` file(s) or directory for ownership, domain, and catalog enrichment. If empty, auto-detects `catalog-info.yaml` at the repository root. |
| `base-ref` | `""` | No | Git base branch or ref for offline baseline comparison. Defaults to `github.base_ref`. Resolved in order: `origin/<ref>`, `refs/heads/<ref>`, then `<ref>`. Ignored when `aine-url` is set. |
| `aine-url` | `""` | No | Live All In Eye server URL (e.g., `https://aine.internal`) used to fetch baseline topology via `GET /api/topology` and generate UI deep-links. Must be `http` or `https` with no userinfo, query string, or fragment. |
| `aine-token` | `""` | No | Bearer token for authenticating against `aine-url`. Passed via the `AINE_TOKEN` environment variable, never on the command line. |
| `workspace` | `"default"` | No | All In Eye workspace ID sent as `X-Atlas-Workspace` when fetching live baseline topology, and appended as `&workspace=...` to UI deep-links when not `"default"`. |
| `facts` | `""` | No | Path to an Iris `facts.json` file (max 4 MiB) for code-level module/file bindings touching changed services or resources. |
| `service` | `""` | No | Service ID or name associated with `facts` (normalized with the `svc:` prefix if omitted). If omitted and the target topology has exactly one service, that service is used automatically. |
| `mermaid` | `"true"` | No | Include the Mermaid architectural diff diagram in the PR comment (`true` / `false`). |
| `fail-on-findings` | `"none"` | No | CI quality gate policy. Exits with code `2` when new findings match the threshold: `none`, `high`, or `any`. See [CI Quality Gate](#ci-quality-gate-fail-on-findings). |
| `comment` | `"true"` | No | Post or update the PR comment with the impact report (`true` / `false`). Set to `"false"` for read-only workflows (such as fork PRs) that still consume step outputs or `report-path`. |
| `comment-if-empty` | `"false"` | No | Create a new PR comment even when no topology changes are detected (`true` / `false`). When `"false"`, the action skips creating a **new** comment on empty diffs, but **still updates an existing `<!-- aine-pr-bot -->` comment** so stale diffs are cleared after a revert. |
| `github-token` | `${{ github.token }}` | No | GitHub token used to list, create, and update PR comments via the GitHub REST API. Passed via `GITHUB_TOKEN` env var. |
| `version` | `"latest"` | No | Release tag of `aine-pr` to download (e.g., `v0.5.0`), `latest` (queries GitHub Releases API), or `source` to build locally with `go build -trimpath`. When `version` is `latest` and no release archive is published (HTTP 404), falls back to building from source if the action source tree is present. |

---

## Outputs Reference

All 9 outputs are written to `GITHUB_OUTPUT` (with control characters stripped) and available via `steps.<id>.outputs.<name>`.

| Output | Type | Example Value | Description |
| :--- | :--- | :--- | :--- |
| `has-changes` | string (`true`/`false`) | `true` | Whether any service, container, resource, or edge was added or removed. |
| `added-services` | integer | `1` | Number of added services. |
| `removed-services` | integer | `0` | Number of removed services. |
| `added-edges` | integer | `1` | Number of added dependency edges. |
| `removed-edges` | integer | `0` | Number of removed dependency edges. |
| `blast-radius-count` | integer | `2` | Total number of services in the 2-hop blast radius. |
| `affected-teams` | comma-separated string | `@commerce,@finance` | Sorted list of unique owner teams across impacted, added, and removed services. |
| `new-findings-count` | integer | `1` | Number of architectural findings newly introduced relative to the baseline. |
| `report-path` | string | `/tmp/runner/aine-pr-report.md` | Filesystem path to the generated Markdown report (`${RUNNER_TEMP}/aine-pr-report.md`). |

<details>
<summary>Example: Using outputs in a follow-up step</summary>

```yaml
- id: arch
  uses: HonestArchitector/All-In-Eye@v1
  with:
    comment: "true"

- name: Notify when multiple teams are impacted
  if: steps.arch.outputs.has-changes == 'true' && steps.arch.outputs.blast-radius-count != '0'
  env:
    AFFECTED_TEAMS: ${{ steps.arch.outputs.affected-teams }}
    BLAST_COUNT: ${{ steps.arch.outputs.blast-radius-count }}
    NEW_FINDINGS: ${{ steps.arch.outputs.new-findings-count }}
    REPORT_PATH: ${{ steps.arch.outputs.report-path }}
  run: |
    echo "Blast radius: ${BLAST_COUNT} service(s) across teams: ${AFFECTED_TEAMS}"
    echo "New findings: ${NEW_FINDINGS}"
    echo "Full Markdown report saved to: ${REPORT_PATH}"
```

</details>

---

## Ownership Enrichment (`CODEOWNERS` & Backstage `catalog-info.yaml`)

To tell reviewers *which teams* are affected by a change, `aine-pr` enriches both the baseline and target topologies with ownership metadata using strict, deterministic precedence:

1. **Explicit manifest labels / annotations** *(highest)* — e.g., `aine.dev/owner`, `owner`, `team` in Kubernetes or Docker Compose manifests. Any service with `OwnerLocked: true` is never overwritten.
2. **Backstage `catalog-info.yaml`** — `kind: Component` entities supply `owner`, `domain` (`spec.system`), and `Catalog` metadata for matching services.
3. **`CODEOWNERS`** *(lowest)* — fills `Owner` for services that still have no owner after manifest labels and catalog enrichment (last matching rule wins).

> [!NOTE]
> **Catalog-only services never create false diffs:** Both `catalog` and `CODEOWNERS` only enrich services that already exist in the parsed baseline or target topology. Entities declared in `catalog-info.yaml` that are not present in your Compose/Kubernetes manifests (or live baseline) are skipped and will never appear as spurious added or removed services.

For the full list of supported labels, annotations, and API import endpoints, see [Service Ownership & Catalog Metadata in the README](../README.md#service-ownership--catalog-metadata).

---

## Baseline Modes & Iris Code Bindings

### Offline Git-Baseline Mode (Default)

When `aine-url` is empty, the action runs entirely inside your CI runner with no external AINE server:

- Checks out the base branch manifests from git using `git show` (requiring `fetch-depth: 0` on `actions/checkout@v4`).
- Parses baseline and PR manifests into an in-memory SQLite store (`max 200` files, `max 2 MiB` per file).
- Computes the exact diff, 2-hop blast radius, affected teams, and newly introduced findings.

Choose offline mode when you want zero infrastructure dependencies, strict self-contained PR reviews, or fast adoption in a single repository.

### Live AINE Baseline Mode

Provide `aine-url` (and optionally `aine-token` and `workspace`) to diff the PR branch against your **running** topology instead of git history:

```yaml
- uses: HonestArchitector/All-In-Eye@v1
  with:
    compose-files: docker-compose.yml
    k8s-paths: deploy/k8s
    aine-url: ${{ vars.AINE_URL }}
    aine-token: ${{ secrets.AINE_TOKEN }}
    workspace: prod
```

- Sends `GET <aine-url>/api/topology` with `Authorization: Bearer $AINE_TOKEN` (when set) and `X-Atlas-Workspace: <workspace>`.
- Catches drift introduced against live OTLP/Beyla-discovered dependencies that may not be expressed in static YAML alone.
- Adds an **`[Open Interactive Map in All In Eye](...)`** deep-link pointing straight to your workspace (`<aine-url>/?view=map&workspace=prod`; the `workspace` query parameter is omitted for `"default"`).

### Iris SDK Code-Level Bindings (`facts` & `service`)

If your CI pipeline generates an Iris `facts.json` file (see [Iris Code Facts Contract](./IRIS_SDK_CONTRACT.md)), pass it via `facts` and `service` to map changed databases, tables, topics, and caches down to exact internal modules and source files:

```yaml
- uses: HonestArchitector/All-In-Eye@v1
  with:
    compose-files: docker-compose.yml
    facts: artifacts/facts.json
    service: billing
```

Only bindings connected to changed services or resources appear in the PR comment so reviewers stay focused on the diff.

---

## CI Quality Gate (`fail-on-findings`)

Use `fail-on-findings` to turn newly introduced architectural facts into an automated check. Existing baseline findings are ignored — only findings **introduced by the PR** are evaluated.

| Policy Value | Fails When (Exit Code `2`) | Best For |
| :--- | :--- | :--- |
| `none` *(default)* | Never fails on findings (informational comment only). | Initial rollout and advisory architecture reviews. |
| `high` | At least one new finding has **any** of: `confidence >= 0.8`, `confidenceLevel == "high"`, `kind == "shared_db_table"`, or `kind == "distributed_cycle"`. | Blocking accidental cross-service database coupling and circular dependencies without failing on low-confidence hints. |
| `any` | At least one new finding of any kind or confidence level (`shared_db_table`, `orphan_resource`, `distributed_cycle`, `high_blast_radius`). | Strict platform or core-infrastructure repositories. |

### Exit Codes

| Exit Code | Meaning |
| :---: | :--- |
| `0` | Analysis succeeded (and any findings did not breach `fail-on-findings`). |
| `1` | Operational error: invalid flag or `fail-on-findings` value, invalid path/ref/URL, download or checksum failure, manifest parse error, or API failure posting the comment. |
| `2` | Findings gate breached: one or more new findings matched `fail-on-findings` (`high` or `any`). The PR comment and step outputs are still written **before** exiting with code `2`. |

> [!TIP]
> To fail CI on a finding threshold while still keeping the PR comment up to date, no extra `if: always()` step is needed — `aine-pr` writes the report, populates `GITHUB_OUTPUT`, and posts/updates the PR comment before returning exit code `2`.

---

## Standalone CLI (`aine-pr`) & GitLab CI

The exact same `aine-pr` binary runs locally, in custom CI systems, and in GitLab CI.

### Useful CLI Flags

| Flag | Env Fallback | Purpose |
| :--- | :--- | :--- |
| `-compose`, `-k8s` | — | PR branch Docker Compose / Kubernetes YAML path(s) or directories. |
| `-base-compose`, `-base-k8s` | — | Offline baseline manifests (when not using `-aine-url`). |
| `-aine-url`, `-token`, `-workspace` | `AINE_URL`, `AINE_TOKEN`, `AINE_WORKSPACE` | Live AINE server baseline and UI deep-links. |
| `-codeowners`, `-catalog` | — | Ownership enrichment files (`CODEOWNERS`, Backstage `catalog-info.yaml`). |
| `-facts`, `-service` | — | Optional Iris `facts.json` and associated service ID/name. |
| `-mermaid=false` | — | Omit the Mermaid diff diagram from Markdown output. |
| `-json` | — | Emit the structured `PRReport` JSON instead of Markdown. |
| `-out` | — | Write report to a file instead of `stdout` (mode `0600`). |
| `-no-comment-if-empty` | — | Skip creating a new PR/MR comment when there are no topology changes (still updates an existing bot comment). |
| `-github-output` | — | Append the 9 action outputs to a file in `GITHUB_OUTPUT` format. |
| `-fail-on-findings` | — | Gate policy: `none` \| `high` \| `any`. |

```bash
# Local offline diff outputting structured JSON
aine-pr \
  -base-compose ./base/docker-compose.yml \
  -compose ./docker-compose.yml \
  -codeowners .github/CODEOWNERS \
  -mermaid=false \
  -json \
  -out pr-report.json
```

### GitLab CI

A ready-to-include GitLab CI template lives at [`deploy/ci/gitlab-aine-pr.yml`](../deploy/ci/gitlab-aine-pr.yml). It builds `aine-pr` and posts/updates a Merge Request note using `CI_API_V4_URL`, `CI_PROJECT_ID`, `CI_MERGE_REQUEST_IID`, and `GITLAB_TOKEN`:

```yaml
include:
  - local: "deploy/ci/gitlab-aine-pr.yml"
```

---

## Security & Permissions

The action and `aine-pr` binary are designed for safe execution in CI environments:

- **Minimal GitHub Permissions:** Only `contents: read` (to read manifests and git history) and `pull-requests: write` (to upsert PR comments) are needed. Pair with `persist-credentials: false` on `actions/checkout@v4`.
- **Zero `${{ }}` Shell Interpolation:** `action.yml` never interpolates inputs or event fields directly into the `run:` command. All values are passed via `env:` variables into `deploy/ci/aine-pr-action.sh`.
- **Secrets via Environment Only:** `AINE_TOKEN` and `GITHUB_TOKEN` are passed exclusively as process environment variables (`AINE_TOKEN=... GITHUB_TOKEN=...`), never as CLI arguments visible in process listings.
- **Verified HTTPS Release Downloads:** Release archives and `SHA256SUMS.txt` are fetched with `curl --proto '=https' --proto-redir '=https' --tlsv1.2` (with size and timeout caps). SHA-256 checksums are verified via `sha256sum` or `shasum -a 256` **before** extracting the binary.
- **Path, Symlink & Archive Guards:**
  - All workspace path inputs reject absolute paths, leading `-`, and `..` traversal; git base refs reject unsafe characters and leading `-`.
  - Release tarballs are inspected before extraction to reject non-regular/non-directory entries (symlinks, devices, FIFOs), absolute paths, and `..` traversals, and extracted with `--no-same-owner --no-same-permissions`.
  - Baseline extraction from git uses `git ls-tree` and accepts only regular blob modes (`100644`, `100755`), skipping symlinks (`120000`) and submodules (`160000`).
  - `aine-pr` uses `os.Lstat` and regular-file checks when reading manifests, ownership files, and `facts.json`, refusing symlinks and non-regular files and enforcing strict byte caps (`2 MiB` manifests, `4 MiB` facts/API lists, `16 MiB` topology response).
- **Mermaid, Markdown & Output Sanitization:** Node and edge labels strip control characters, brackets, HTML angle brackets, quotes, backticks, and Mermaid directive/edge tokens (`%%`, `-->`, `-.`, `:::`). Markdown text, table cells, and inline code escape special characters and strip HTML comment markers (`<!--`, `-->`). UI deep-links allow only `http`/`https` schemes without userinfo and percent-encode delimiter characters. `GITHUB_OUTPUT` values strip newlines and control characters.
- **No-Redirect HTTP Client:** All outbound HTTP calls from `aine-pr` (to `aine-url`, GitHub API, and GitLab API) disable automatic redirects (`http.ErrUseLastResponse`) and enforce a 15-second timeout so bearer tokens are never forwarded to unexpected hosts.
- **Fork Pull Requests:** On `pull_request` events from forks, GitHub provides a read-only `GITHUB_TOKEN`. Set `comment: "false"` when running on untrusted forks (otherwise posting the comment fails with HTTP `403` and exit code `1`). Do not pass `AINE_TOKEN` secrets into untrusted fork runs.
- **Pin to Full Commit SHAs:** For production supply-chain hardening, pin action references (both `HonestArchitector/All-In-Eye` and `actions/checkout`) to full 40-character commit SHAs and keep them updated with Dependabot or Renovate.

---

## GitHub Enterprise Server & Self-Hosted Runners

- **GitHub Enterprise Server (GHES):** The action automatically passes `${{ github.api_url }}` (`GITHUB_API_URL`) to `-github-api-url`, so PR comments are posted back to your GHES API endpoint rather than `github.com`.
- **Air-Gapped or Firewalled Runners:** Pre-built release downloads always contact `api.github.com` / `github.com`. If your runners cannot reach `github.com`, set `version: source` (requires Go 1.24+ on the runner) so `aine-pr` is compiled locally from the checked-out action repository.
- **Runner Requirements:**
  - OS / Arch for pre-built binaries: **Linux** or **Darwin** (`amd64` or `arm64`). Windows runners are not supported by the shell wrapper.
  - Required utilities: `bash`, `git`, `curl`, `tar`, and `sha256sum` (or `shasum`). `jq` or `python3` is optional for parsing the `latest` release tag (falls back to `sed`).
  - With `version: source`: `go` (`1.24+`) must be installed on `PATH`.

---

## Related Documentation

- [Connecting Services & Infrastructure](./CONNECTING_SERVICES.md)
- [Iris Code Facts Contract (`facts.json`)](./IRIS_SDK_CONTRACT.md)
- [User Guide & Deployment Plan](./USER_AND_DEPLOY_GUIDE.md)
- [Security, Privacy & HA Guide](./SECURITY.md)
- [GitLab CI Template (`deploy/ci/gitlab-aine-pr.yml`)](../deploy/ci/gitlab-aine-pr.yml)
