import type { HeuristicFinding, HeuristicKind } from "./types.ts";

export interface FindingHighlights {
  nodeIds: Set<string>;
  edgeIds: Set<string>;
}

/**
 * Computes sets of highlighted node IDs and edge IDs for the toggleable Heuristics overlay.
 * When activeFindingId is set, only that finding's nodes and edges are highlighted;
 * otherwise all findings are highlighted.
 */
export function getFindingHighlightSets(
  findings: HeuristicFinding[],
  enabled: boolean,
  activeFindingId: string | null
): FindingHighlights {
  const nodeIds = new Set<string>();
  const edgeIds = new Set<string>();
  if (!enabled || findings.length === 0) {
    return { nodeIds, edgeIds };
  }

  const target = activeFindingId
    ? findings.filter((f) => f.id === activeFindingId)
    : findings;

  for (const f of target) {
    for (const id of f.nodeIds ?? []) nodeIds.add(id);
    for (const id of f.edgeIds ?? []) edgeIds.add(id);
  }
  return { nodeIds, edgeIds };
}

export function filterFindingsForNode(
  findings: HeuristicFinding[],
  nodeId: string
): HeuristicFinding[] {
  return findings.filter((f) => (f.nodeIds ?? []).includes(nodeId));
}

export function formatHeuristicKindLabel(kind: HeuristicKind): string {
  switch (kind) {
    case "shared_db_table":
      return "Shared DB Table";
    case "orphan_resource":
      return "Orphan Topic / Queue";
    case "distributed_cycle":
      return "Distributed Cycle";
    case "high_blast_radius":
      return "Cross-Service Blast Radius";
    case "unowned_service":
      return "Unowned Services";
    case "cross_team_shared_db":
      return "Cross-Team Shared DB";
    case "high_cross_team_coupling":
      return "Cross-Team Coupling";
    case "single_point_of_failure":
      return "Single Point of Failure";
    case "hot_shard_risk":
      return "Hot Shard Risk";
    case "single_az_exposure":
      return "Single-AZ Exposure";
    case "retry_storm_risk":
      return "Retry Storm Risk";
    case "timeout_cascade":
      return "Timeout Cascade";
    case "dual_write_hazard":
      return "Dual-Write Hazard";
  }
}

export function formatConfidencePercent(confidence: number): string {
  const clamped = Math.max(0, Math.min(1, confidence));
  return `${Math.round(clamped * 100)}%`;
}
