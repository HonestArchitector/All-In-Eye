# `@all-in-eye/lab-kit` (Private Package)

Embeddable architecture lab engine extracted from `All-In-Eye-OSS` (`v0.2.0`). Designed for authorized external host applications that need interactive system design, stress-test simulation, team topology modeling, and deterministic challenge evaluation without embedding the full AINE server UI.

- **No AINE chrome:** zero references to backend `/api/*`, `OTLP`, `Auth`, or `Workspaces`.
- **100% deterministic core (Zero-AI):** board editing, Miro-style authoring, `Board ↔ Board Diff`, heuristics, animated stress-test & chaos simulation, Team Topologies, and `evaluateArchitectureChallenge` work without any AI or server. `AI Brief` UI buttons are removed; headless formatter helpers (`formatStressBriefForAI`, `formatTeamTopologiesBriefForAI`, `formatChallengeResultForAI`) remain exported for optional AI/MCP workflows.
- **License:** **NOT MIT.** Private Dual-License / AGPL-3.0 governed by [LICENSE](./LICENSE) (`"license": "SEE LICENSE IN LICENSE"`).

## Installation

### Local development (sibling host checkout)
```json
{
  "dependencies": {
    "@all-in-eye/lab-kit": "file:../All-In-Eye-OSS/packages/lab-kit"
  }
}
```

### Private GitHub Packages (CI / Docker)
Configure `.npmrc` with a read-only package token for the private registry (`https://npm.pkg.github.com`) and install `@all-in-eye/lab-kit` under the agreed private scope.

## Workbench Modes (`WorkbenchMode`)

`ArchitectureWorkbench` ships with four interactive modes controlled via `mode` / `initialMode` / `onModeChange` (`"edit" | "diff" | "stress" | "teams"`):

| Mode | Tab Label | Key Capabilities |
| :--- | :--- | :--- |
| `"edit"` | **Edit** | Blank / starter template authoring, Drag-Port-to-Spawn (`Spawn & Connect`), container resize with minimum-bounds clamping, drag-to-reparent non-service nodes, `Shift+Click` / `Shift+Drag` multi-select with floating Bulk Action Bar (`Save Template`, `Assign to Team…`, `Delete`, `Clear`), custom `My Templates`, Undo/Redo, and JSON import/export. |
| `"diff"` | **Diff** | Structural `Before → After` comparison against `compareBaseBoard` (or `challenge.initialBoard` / initial seed board) with live node deltas, `Shared DB`, `Cycles`, `Orphans`, and estimated Breaking Point RPS (`BP RPS`). |
| `"stress"` | **Stress** | Zero-AI educational load & chaos simulator with animated SVG `<animateMotion>` traffic particles, hover path emphasis, pulsing critical/degraded halos, utilization bars, hover chaos pills (`KILL`/`UP`, `+500ms`/`0ms`), Load RPS slider + presets (`100`–`5k`), clickable Ramp-Up sparkline (`0.5×`/`1×`/`2×`), and **Pin Baseline** (`Before → After` deltas). |
| `"teams"` | **Teams** | Team Topologies overlay (`Stream-Aligned`, `Platform`, `Enabling`, `Complicated Subsystem`), obstacle-aware `X-as-a-Service` / `Collaboration` / `Facilitating` links, `+ Lasso Team` (`Shift+Drag`) creation, corner-handle zone resize to reassign members, **Conway & Load** heuristics, `Sync from Owners`, and reusable Team **Presets**. |

## Public Exports

Every symbol below is exported from `@all-in-eye/lab-kit`:

| Category | Exports |
| :--- | :--- |
| **React Components** | `ArchitectureWorkbench`, `ServiceDrilldown` (alias of `LabServiceDrilldown`), `LabServiceDrilldown`, `RawServiceDrilldown`, `TeamTopologiesPanel`, `EMPTY_TOPOLOGY` |
| **Board, Diff & Templates** | `boardToTopology`, `inferDraftEdgeKind`, `isBlankBoardMode`, `captureObjectTemplateFromSelection`, `computeTopologyDiff`, `buildMergedDiffView`, `computeHeuristicsDelta`, `analyzeClientHeuristics`, `computeBlastRadius` |
| **Stress-Test & Chaos (Zero-AI)** | `runStressTest`, `runStressRampUp`, `computeBreakingPointRps`, `generateStressScenarios`, `createPinnedBaseline`, `computeStressBaselineDelta`, `extractBoardSimProfiles`, `extractBoardEdgeMeta`, `DEFAULT_SIM_PROFILES`, `EDUCATIONAL_LOAD_MODEL_DISCLAIMER` |
| **Team Topologies** | `analyzeTeamTopologies`, `deriveTeamsFromServiceOwners`, `TEAM_KIND_META`, `TEAM_INTERACTION_META` |
| **Challenges & Headless Formatters** | `evaluateArchitectureChallenge`, `formatStressBriefForAI`, `formatTeamTopologiesBriefForAI`, `formatChallengeResultForAI` |
| **Key TypeScript Types** | `ArchitectureWorkbenchProps`, `WorkbenchMode`, `LabServiceDrilldownProps`, `TeamTopologiesPanelProps`, `PinnedStressBaseline`, `StressBaselineDelta`, `DiffStatus`, `HeuristicsDiffMetric`, `HeuristicsDiffSummary`, `MergedDiffView`, `TeamInteractionMeta`, `TeamKindMeta`, plus shared domain types (`DraftOverlay`, `Topology`, `TopologyDiff`, `NodeSimProfile`, `StressScenario`, `StressReport`, `StressRampUpResult`, `Team`, `TeamInteraction`, `TeamTopologiesFindings`, `ArchitectureChallenge`, `ChallengeResult`, `AineFacts`, etc.) |

## Usage

### 1. Embedded Workbench (All 4 Modes)

```tsx
import { useState } from "react";
import {
  ArchitectureWorkbench,
  type ArchitectureChallenge,
  type DraftOverlay,
  type WorkbenchMode,
} from "@all-in-eye/lab-kit";
import "@all-in-eye/lab-kit/styles.css";

export function ArchLab({
  challenge,
  theme,
}: {
  challenge: ArchitectureChallenge;
  theme: "light" | "dark";
}) {
  const [mode, setMode] = useState<WorkbenchMode>("edit");
  const [board, setBoard] = useState<DraftOverlay>(challenge.initialBoard);

  return (
    <div style={{ height: 680 }}>
      <ArchitectureWorkbench
        board={board}
        onBoardChange={setBoard}
        compareBaseBoard={challenge.initialBoard}
        challenge={challenge}
        mode={mode}
        onModeChange={setMode}
        theme={theme}
        onEvaluate={(result) => console.log(result)}
      />
    </div>
  );
}
```

### 2. Headless Baseline Comparison (`Pin Baseline`) & Selection Templates

```ts
import {
  boardToTopology,
  captureObjectTemplateFromSelection,
  computeBreakingPointRps,
  computeStressBaselineDelta,
  createPinnedBaseline,
  generateStressScenarios,
  runStressTest,
  type DraftOverlay,
  type PinnedStressBaseline,
  type StressBaselineDelta,
} from "@all-in-eye/lab-kit";

// 1. Pin a stress-test baseline before refactoring, then compute deltas afterward
const beforeTopo = boardToTopology(beforeBoard);
const scenario = generateStressScenarios(beforeTopo, beforeBoard)[0];
const beforeReport = runStressTest(beforeTopo, scenario);
const baseline: PinnedStressBaseline = createPinnedBaseline(
  "Before cache",
  beforeReport,
  computeBreakingPointRps(beforeTopo, beforeBoard)
);

const afterTopo = boardToTopology(afterBoard);
const afterReport = runStressTest(afterTopo, scenario);
const delta: StressBaselineDelta = computeStressBaselineDelta(
  baseline,
  afterReport,
  computeBreakingPointRps(afterTopo, afterBoard)
);
console.log(delta.verdict, delta.breakingPointDelta, delta.p95DeltaMs, delta.errorRateDelta);

// 2. Capture a reusable object template from selected draft nodes & containers
const template = captureObjectTemplateFromSelection(
  afterBoard,
  new Set(["draft:svc-1", "draft:cache-1"]),
  new Set(["draft:cont-redis-1"]),
  "Cached API Fragment"
);
```

## CSS Isolation & Theming (`--aine-*`)

All styles are strictly scoped inside `.aine-lab-root` with no global resets on `html`, `body`, `#root`, `*`, or `button`, making it safe alongside **Tailwind v4 Preflight**.

Override theme tokens on `.aine-lab-root` (or a parent wrapper):

```css
.aine-lab-root {
  --aine-bg: #f7f8fa;
  --aine-surface: #ffffff;
  --aine-surface-alt: #f1f5f9;
  --aine-border: rgba(15, 23, 42, 0.12);
  --aine-text: #0f172a;
  --aine-muted: #52627a;
  --aine-accent: #2563eb;
  --aine-danger: #dc2626;
  --aine-warn: #f59e0b;
  --aine-ok: #10b981;
  --aine-grid: #cbd5e1;
}
```

## Building from `All-In-Eye-OSS`

```bash
cd web
npm run build:lab-kit
```

Outputs:
- `packages/lab-kit/dist/index.js` (ESM bundle, `react`/`react-dom` externalized)
- `packages/lab-kit/dist/styles.css` (scoped `.aine-lab-root` CSS)
- `packages/lab-kit/dist/types/lab-kit/index.d.ts` (TypeScript declarations)
