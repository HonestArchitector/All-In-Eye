import type {
  ChangeFeedKind,
  HeuristicDeltaSummary,
  TopologyDiffSummary,
} from "./types.ts";

export interface DeltaChip {
  key: string;
  label: string;
  tone: "added" | "removed";
}

export function formatChangeFeedOrigin(kind: ChangeFeedKind): string {
  switch (kind) {
    case "live_drift":
      return "Live Drift";
    case "weekly_digest":
      return "Weekly Digest";
    case "release_snapshot":
      return "Release Snapshot";
  }
}

export function formatRelativeTime(isoTimestamp: string, nowMs: number = Date.now()): string {
  const parsed = Date.parse(isoTimestamp);
  if (!Number.isFinite(parsed)) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) return `${diffDays}d ago`;
  const diffMonths = Math.floor(diffDays / 30);
  if (diffMonths < 12) return `${diffMonths}mo ago`;
  return new Date(parsed).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function formatCompactHeuristicKind(kind: string): string {
  switch (kind) {
    case "shared_db_table":
      return "Shared DB Table";
    case "orphan_resource":
      return "Orphan Topic";
    case "distributed_cycle":
      return "Cycle";
    case "high_blast_radius":
      return "Blast Radius";
    case "unowned_service":
      return "unowned";
    default:
      return kind.replace(/_/g, " ");
  }
}

export function buildDeltaChips(
  structural: TopologyDiffSummary,
  heuristics: HeuristicDeltaSummary
): DeltaChip[] {
  const chips: DeltaChip[] = [];

  if (structural.addedServices > 0) {
    chips.push({ key: "add-svc", label: `+${structural.addedServices} svc`, tone: "added" });
  }
  if (structural.removedServices > 0) {
    chips.push({ key: "rem-svc", label: `-${structural.removedServices} svc`, tone: "removed" });
  }
  if (structural.addedContainers > 0) {
    chips.push({ key: "add-ctr", label: `+${structural.addedContainers} ctr`, tone: "added" });
  }
  if (structural.removedContainers > 0) {
    chips.push({ key: "rem-ctr", label: `-${structural.removedContainers} ctr`, tone: "removed" });
  }
  if (structural.addedResources > 0) {
    chips.push({ key: "add-res", label: `+${structural.addedResources} res`, tone: "added" });
  }
  if (structural.removedResources > 0) {
    chips.push({ key: "rem-res", label: `-${structural.removedResources} res`, tone: "removed" });
  }
  if (structural.addedEdges > 0) {
    chips.push({ key: "add-edge", label: `+${structural.addedEdges} links`, tone: "added" });
  }
  if (structural.removedEdges > 0) {
    chips.push({ key: "rem-edge", label: `-${structural.removedEdges} links`, tone: "removed" });
  }

  for (const [kind, count] of Object.entries(heuristics.addedByKind ?? {}).sort(([a], [b]) =>
    a.localeCompare(b)
  )) {
    if (count > 0) {
      chips.push({
        key: `add-h-${kind}`,
        label: `+${count} ${formatCompactHeuristicKind(kind)}`,
        tone: "added",
      });
    }
  }

  for (const [kind, count] of Object.entries(heuristics.resolvedByKind ?? {}).sort(([a], [b]) =>
    a.localeCompare(b)
  )) {
    if (count > 0) {
      chips.push({
        key: `rem-h-${kind}`,
        label: `-${count} ${formatCompactHeuristicKind(kind)}`,
        tone: "removed",
      });
    }
  }

  return chips;
}
