import type { Container, Edge, Resource, Service, Topology, TopologyDiff } from "./types.ts";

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
