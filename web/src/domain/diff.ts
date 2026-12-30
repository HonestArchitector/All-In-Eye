import { computeBlastRadius } from "./blastRadius.ts";
import { analyzeClientHeuristics } from "./clientHeuristics.ts";
import type {
  Container,
  DraftOverlay,
  Edge,
  Resource,
  Service,
  Topology,
  TopologyDiff,
  TopologyDiffRef,
} from "./types.ts";

export type DiffStatus = "added" | "removed" | "unchanged";

export interface MergedDiffView {
  topology: Topology;
  nodeStatus: Record<string, DiffStatus>;
  edgeStatus: Record<string, DiffStatus>;
}

export function edgeDiffKey(e: Edge): string {
  return `${e.from}|${e.to}|${e.kind}|${e.direction}`;
}

/**
 * Merges base and target topologies from a TopologyDiff into a single union Topology
 * with per-node and per-edge status tags ("added" | "removed" | "unchanged") for canvas rendering.
 */
export function buildMergedDiffView(diff: TopologyDiff): MergedDiffView {
  const nodeStatus: Record<string, DiffStatus> = {};
  const edgeStatus: Record<string, DiffStatus> = {};

  const addedSvcIds = new Set(diff.addedServices.map((s) => s.id));
  const removedSvcIds = new Set(diff.removedServices.map((s) => s.id));
  const addedContIds = new Set(diff.addedContainers.map((c) => c.id));
  const removedContIds = new Set(diff.removedContainers.map((c) => c.id));
  const addedResIds = new Set(diff.addedResources.map((r) => r.id));
  const removedResIds = new Set(diff.removedResources.map((r) => r.id));
  const addedEdgeKeys = new Set(diff.addedEdges.map(edgeDiffKey));
  const removedEdgeKeys = new Set(diff.removedEdges.map(edgeDiffKey));

  // Services: target services + removed services from base
  const services: Service[] = [];
  const seenSvc = new Set<string>();
  for (const s of diff.target.services) {
    seenSvc.add(s.id);
    services.push(s);
    nodeStatus[s.id] = addedSvcIds.has(s.id) ? "added" : "unchanged";
  }
  for (const s of diff.removedServices) {
    if (!seenSvc.has(s.id)) {
      seenSvc.add(s.id);
      services.push(s);
      nodeStatus[s.id] = "removed";
    }
  }

  // Containers & Resources: union of target and base containers/resources
  const contMap = new Map<string, Container>();
  for (const c of diff.target.containers) {
    contMap.set(c.id, { ...c, resources: [...c.resources] });
    nodeStatus[c.id] = addedContIds.has(c.id) ? "added" : "unchanged";
    for (const r of c.resources) {
      nodeStatus[r.id] = addedResIds.has(r.id) ? "added" : "unchanged";
    }
  }
  for (const c of diff.base.containers) {
    let existing = contMap.get(c.id);
    if (!existing) {
      existing = { ...c, resources: [] };
      contMap.set(c.id, existing);
      nodeStatus[c.id] = removedContIds.has(c.id) ? "removed" : "unchanged";
    }
    const existingResIds = new Set(existing.resources.map((r) => r.id));
    for (const r of c.resources) {
      if (!existingResIds.has(r.id)) {
        existing.resources.push(r);
        nodeStatus[r.id] = removedResIds.has(r.id) ? "removed" : "unchanged";
      }
    }
  }

  // Edges: target edges + removed edges from base
  const edges: Edge[] = [];
  const seenEdge = new Set<string>();
  for (const e of diff.target.edges) {
    const k = edgeDiffKey(e);
    seenEdge.add(k);
    edges.push(e);
    edgeStatus[e.id] = addedEdgeKeys.has(k) ? "added" : "unchanged";
  }
  for (const e of diff.removedEdges) {
    const k = edgeDiffKey(e);
    if (!seenEdge.has(k)) {
      seenEdge.add(k);
      const removedId = e.id.startsWith("removed:") ? e.id : `removed:${e.id}`;
      edges.push({ ...e, id: removedId });
      edgeStatus[removedId] = removedEdgeKeys.has(k) ? "removed" : "unchanged";
    }
  }

  // Ensure every removed resource has its status set even if container differed
  for (const r of diff.removedResources as Resource[]) {
    if (!nodeStatus[r.id]) {
      nodeStatus[r.id] = "removed";
    }
  }
  for (const s of diff.removedServices) {
    if (removedSvcIds.has(s.id)) {
      nodeStatus[s.id] = "removed";
    }
  }

  return {
    topology: {
      schemaVersion: diff.target.schemaVersion || diff.base.schemaVersion || "1.0.0",
      services,
      containers: Array.from(contMap.values()),
      edges,
    },
    nodeStatus,
    edgeStatus,
  };
}

/**
 * Deterministic client-side equivalent of backend domain.DiffTopologies.
 * Supports Live <-> Board, Board A <-> Board B, and Snapshot <-> Board diffs without server calls.
 */
export function computeTopologyDiff(
  fromRef: TopologyDiffRef,
  toRef: TopologyDiffRef,
  base: Topology,
  target: Topology
): TopologyDiff {
  const addedServices: Service[] = [];
  const removedServices: Service[] = [];
  const addedContainers: Container[] = [];
  const removedContainers: Container[] = [];
  const addedResources: Resource[] = [];
  const removedResources: Resource[] = [];
  const addedEdges: Edge[] = [];
  const removedEdges: Edge[] = [];

  const baseSvc = new Map<string, Service>(base.services.map((s) => [s.id, s]));
  const targetSvc = new Map<string, Service>();
  for (const s of target.services) {
    targetSvc.set(s.id, s);
    if (!baseSvc.has(s.id)) addedServices.push(s);
  }
  for (const s of base.services) {
    if (!targetSvc.has(s.id)) removedServices.push(s);
  }

  const baseCont = new Map<string, Container>();
  const baseRes = new Map<string, Resource>();
  for (const c of base.containers) {
    baseCont.set(c.id, c);
    for (const r of c.resources) baseRes.set(r.id, r);
  }
  const targetCont = new Map<string, Container>();
  const targetRes = new Map<string, Resource>();
  for (const c of target.containers) {
    targetCont.set(c.id, c);
    if (!baseCont.has(c.id)) addedContainers.push(c);
    for (const r of c.resources) {
      targetRes.set(r.id, r);
      if (!baseRes.has(r.id)) addedResources.push(r);
    }
  }
  for (const c of base.containers) {
    if (!targetCont.has(c.id)) removedContainers.push(c);
    for (const r of c.resources) {
      if (!targetRes.has(r.id)) removedResources.push(r);
    }
  }

  const baseEdges = new Map<string, Edge>();
  for (const e of base.edges) baseEdges.set(edgeDiffKey(e), e);
  const targetEdges = new Map<string, Edge>();
  for (const e of target.edges) {
    const k = edgeDiffKey(e);
    targetEdges.set(k, e);
    if (!baseEdges.has(k)) addedEdges.push(e);
  }
  for (const e of base.edges) {
    if (!targetEdges.has(edgeDiffKey(e))) removedEdges.push(e);
  }

  const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
  const byEdgeKey = (a: Edge, b: Edge) => edgeDiffKey(a).localeCompare(edgeDiffKey(b));

  addedServices.sort(byId);
  removedServices.sort(byId);
  addedContainers.sort(byId);
  removedContainers.sort(byId);
  addedResources.sort(byId);
  removedResources.sort(byId);
  addedEdges.sort(byEdgeKey);
  removedEdges.sort(byEdgeKey);

  return {
    from: fromRef,
    to: toRef,
    summary: {
      addedServices: addedServices.length,
      removedServices: removedServices.length,
      addedContainers: addedContainers.length,
      removedContainers: removedContainers.length,
      addedResources: addedResources.length,
      removedResources: removedResources.length,
      addedEdges: addedEdges.length,
      removedEdges: removedEdges.length,
    },
    addedServices,
    removedServices,
    addedContainers,
    removedContainers,
    addedResources,
    removedResources,
    addedEdges,
    removedEdges,
    base,
    target,
  };
}

export interface HeuristicsDiffMetric {
  before: number;
  after: number;
  delta: number;
}

export interface HeuristicsDiffSummary {
  sharedDbTables: HeuristicsDiffMetric;
  distributedCycles: HeuristicsDiffMetric;
  orphanResources: HeuristicsDiffMetric;
  maxBlastRadius: HeuristicsDiffMetric;
  totalFindings: HeuristicsDiffMetric;
  singlePointsOfFailure?: HeuristicsDiffMetric;
  hotShardRisks?: HeuristicsDiffMetric;
  singleAzExposure?: HeuristicsDiffMetric;
  retryStormRisks?: HeuristicsDiffMetric;
  timeoutCascades?: HeuristicsDiffMetric;
  dualWriteHazards?: HeuristicsDiffMetric;
}

function makeMetric(before: number, after: number): HeuristicsDiffMetric {
  return { before, after, delta: after - before };
}

function computeMaxBlastRadius(topo: Topology): number {
  let max = 0;
  for (const s of topo.services) {
    const count = computeBlastRadius(topo, s.id).totalImpactedCount;
    if (count > max) max = count;
  }
  for (const c of topo.containers) {
    for (const r of c.resources) {
      const count = computeBlastRadius(topo, r.id).totalImpactedCount;
      if (count > max) max = count;
    }
  }
  return max;
}

/**
 * Compares objective structural heuristics between base and target topologies
 * (e.g. Live -> Board or Board A -> Board B).
 */
export function computeHeuristicsDelta(
  base: Topology,
  target: Topology,
  baseBoard?: DraftOverlay | null,
  targetBoard?: DraftOverlay | null
): HeuristicsDiffSummary {
  const baseFindings = analyzeClientHeuristics(base, baseBoard);
  const targetFindings = analyzeClientHeuristics(target, targetBoard);

  const countKind = (list: ReturnType<typeof analyzeClientHeuristics>, kind: string) =>
    list.filter((f) => f.kind === kind).length;

  return {
    sharedDbTables: makeMetric(
      countKind(baseFindings, "shared_db_table"),
      countKind(targetFindings, "shared_db_table")
    ),
    distributedCycles: makeMetric(
      countKind(baseFindings, "distributed_cycle"),
      countKind(targetFindings, "distributed_cycle")
    ),
    orphanResources: makeMetric(
      countKind(baseFindings, "orphan_resource"),
      countKind(targetFindings, "orphan_resource")
    ),
    maxBlastRadius: makeMetric(computeMaxBlastRadius(base), computeMaxBlastRadius(target)),
    totalFindings: makeMetric(baseFindings.length, targetFindings.length),
    singlePointsOfFailure: makeMetric(
      countKind(baseFindings, "single_point_of_failure"),
      countKind(targetFindings, "single_point_of_failure")
    ),
    hotShardRisks: makeMetric(
      countKind(baseFindings, "hot_shard_risk"),
      countKind(targetFindings, "hot_shard_risk")
    ),
    singleAzExposure: makeMetric(
      countKind(baseFindings, "single_az_exposure"),
      countKind(targetFindings, "single_az_exposure")
    ),
    retryStormRisks: makeMetric(
      countKind(baseFindings, "retry_storm_risk"),
      countKind(targetFindings, "retry_storm_risk")
    ),
    timeoutCascades: makeMetric(
      countKind(baseFindings, "timeout_cascade"),
      countKind(targetFindings, "timeout_cascade")
    ),
    dualWriteHazards: makeMetric(
      countKind(baseFindings, "dual_write_hazard"),
      countKind(targetFindings, "dual_write_hazard")
    ),
  };
}
