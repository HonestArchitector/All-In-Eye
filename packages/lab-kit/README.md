# `@all-in-eye/lab-kit` (Private Package)

Embeddable architecture lab engine extracted from `All-In-Eye-OSS`.

- **No AINE chrome:** zero references to backend `/api/*`, `OTLP`, `Auth`, or `Workspaces`.
- **100% deterministic core (Zero-AI):** board editing, diff, heuristics, stress-test & chaos simulation, and `evaluateArchitectureChallenge` work without any AI or server. Compact diagnostic briefs (`formatStressBriefForAI`, `formatChallengeResultForAI`) are provided for optional AI/MCP workflows.
- **License:** **NOT MIT.** Private Dual-License / AGPL-3.0 governed by [LICENSE](./LICENSE).

## Installation

### Local development (Feynaro monorepo / sibling checkout)
```json
{
  "dependencies": {
    "@all-in-eye/lab-kit": "file:../All-In-Eye-OSS/packages/lab-kit"
  }
}
```

### Private GitHub Packages (CI / Docker)
Configure `.npmrc` with a read-only package token for the private registry (`https://npm.pkg.github.com`) and install `@all-in-eye/lab-kit` under the agreed private scope.

## Usage

```tsx
import {
  ArchitectureWorkbench,
  ServiceDrilldown,
  evaluateArchitectureChallenge,
} from "@all-in-eye/lab-kit";
import "@all-in-eye/lab-kit/styles.css";

export function ArchLab({ challenge, theme }: { challenge: any; theme: "light" | "dark" }) {
  return (
    <div style={{ height: 640 }}>
      <ArchitectureWorkbench
        challenge={challenge}
        theme={theme}
        onEvaluate={(result) => console.log(result)}
      />
    </div>
  );
}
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
