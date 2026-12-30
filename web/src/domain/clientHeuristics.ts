import { resolveNodeArchetype } from "./architecturePresets.ts";
import {
  extractBoardEdgeMeta,
  extractBoardNodeMeta,
  extractBoardSimProfiles,
  resolveProfile,
  type ResolvedNodeSimProfile,
} from "./stressProfiles.ts";
import type {
  ConfidenceLevel,
  Container,
  ContainerKind,
  DraftOverlay,
  Edge,
  HeuristicFinding,
  NodeArchetype,
  Resource,
  Service,
  Source,
  StressEdgeMeta,
  Topology,
} from "./types.ts";

const INFRA_CONTAINER_KINDS = new Set<ContainerKind>([
  "postgres",
  "mysql",
  "mongodb",
  "redis",
  "kafka",
  "rabbitmq",
]);

function confidenceBucket(c: number): ConfidenceLevel {
  if (c >= 0.8) return "high";
  if (c >= 0.55) return "medium";
  return "low";
}

function capitalize(s: string): string {
  if (!s) return s;
  return s[0].toUpperCase() + s.slice(1);
}

function sortedServiceNames(ids: Set<string>, serviceMap: Map<string, Service>): string[] {
  return Array.from(ids)
    .map((id) => serviceMap.get(id)?.name ?? id)
    .sort((a, b) => a.localeCompare(b));
}

function canonicalCycleKey(nodes: string[]): string {
  if (nodes.length === 0) return "";
  let minIdx = 0;
  for (let i = 1; i < nodes.length; i += 1) {
    if (nodes[i] < nodes[minIdx]) minIdx = i;
  }
  return [...nodes.slice(minIdx), ...nodes.slice(0, minIdx)].join("|");
}

function classifyDBWrite(
  e: Edge,
  serviceMap: Map<string, Service>,
  resourceMap: Map<string, Resource>,
  containerByResource: Map<string, Container>
): { resId: string; svcId: string; isWrite: boolean; explicit: boolean } {
  let svcId = "";
  let resId = "";
  if (serviceMap.has(e.from) && resourceMap.has(e.to)) {
    svcId = e.from;
    resId = e.to;
  } else if (serviceMap.has(e.to) && resourceMap.has(e.from)) {
    svcId = e.to;
    resId = e.from;
  }
  if (!resId) {
    return { resId: "", svcId: "", isWrite: false, explicit: false };
  }

  const res = resourceMap.get(resId)!;
  const cont = containerByResource.get(resId)!;
  if (res.kind === "database") {
    return { resId: "", svcId: "", isWrite: false, explicit: false };
  }
  if (
    res.kind !== "table" &&
    cont.kind !== "postgres" &&
    cont.kind !== "mysql" &&
    cont.kind !== "mongodb"
  ) {
    return { resId: "", svcId: "", isWrite: false, explicit: false };
  }

  const ops = e.operations ?? [];
  for (const op of ops) {
    const u = op.toUpperCase();
    if (
      u.includes("INSERT") ||
      u.includes("UPDATE") ||
      u.includes("DELETE") ||
      u.includes("WRITE") ||
      u.includes("UPSERT") ||
      u.includes("SAVE")
    ) {
      return { resId, svcId, isWrite: true, explicit: true };
    }
  }

  if (ops.length === 0) {
    if (e.from === svcId && (e.direction === "out" || e.direction === "both")) {
      return { resId, svcId, isWrite: true, explicit: false };
    }
    if (e.to === svcId && (e.direction === "in" || e.direction === "both")) {
      return { resId, svcId, isWrite: true, explicit: false };
    }
  }

  return { resId: "", svcId: "", isWrite: false, explicit: false };
}

function detectSharedDBTables(
  topo: Topology,
  serviceMap: Map<string, Service>,
  resourceMap: Map<string, Resource>,
  containerByResource: Map<string, Container>
): HeuristicFinding[] {
  interface WriterInfo {
    serviceId: string;
    edgeId: string;
    explicit: boolean;
    ops: string[];
  }
  const writersByRes = new Map<string, WriterInfo[]>();

  for (const e of topo.edges) {
    const result = classifyDBWrite(e, serviceMap, resourceMap, containerByResource);
    if (!result.isWrite) continue;
    const list = writersByRes.get(result.resId) ?? [];
    list.push({
      serviceId: result.svcId,
      edgeId: e.id,
      explicit: result.explicit,
      ops: e.operations ?? [],
    });
    writersByRes.set(result.resId, list);
  }

  const out: HeuristicFinding[] = [];
  for (const [resId, writers] of writersByRes) {
    const uniqueServices = new Map<string, WriterInfo>();
    for (const w of writers) {
      const prev = uniqueServices.get(w.serviceId);
      if (!prev || (w.explicit && !prev.explicit)) {
        uniqueServices.set(w.serviceId, w);
      }
    }
    if (uniqueServices.size < 2) continue;

    const res = resourceMap.get(resId)!;
    const cont = containerByResource.get(resId)!;
    const svcIds = Array.from(uniqueServices.keys()).sort((a, b) => a.localeCompare(b));
    const svcNames: string[] = [];
    const nodeIds = [resId];
    const edgeIds: string[] = [];
    const evidence: string[] = [];
    let allExplicit = true;

    for (const id of svcIds) {
      const w = uniqueServices.get(id)!;
      const name = serviceMap.get(id)?.name ?? id;
      svcNames.push(name);
      nodeIds.push(id);
      edgeIds.push(w.edgeId);
      if (!w.explicit) allExplicit = false;
      const opDesc = w.ops.length > 0 ? w.ops.join(", ") : "write direction";
      evidence.push(`${name} writes to ${res.name} (${opDesc})`);
    }

    const confidence = allExplicit ? 0.92 : 0.72;
    out.push({
      id: `finding:shared_db_table:${resId}`,
      kind: "shared_db_table",
      title: `Shared Database Table: ${res.name}`,
      fact: `${svcNames.length} services (${svcNames.join(", ")}) write to table "${res.name}" in ${cont.name}.`,
      confidence,
      confidenceLevel: confidenceBucket(confidence),
      evidence,
      nodeIds,
      edgeIds,
    });
  }
  return out;
}

function detectOrphanResources(
  topo: Topology,
  serviceMap: Map<string, Service>,
  resourceMap: Map<string, Resource>,
  containerByResource: Map<string, Container>
): HeuristicFinding[] {
  interface FlowInfo {
    producers: Set<string>;
    consumers: Set<string>;
    edgeIds: string[];
  }
  const flows = new Map<string, FlowInfo>();
  for (const [id, r] of resourceMap) {
    if (r.kind === "topic" || r.kind === "queue") {
      flows.set(id, { producers: new Set(), consumers: new Set(), edgeIds: [] });
    }
  }

  for (const e of topo.edges) {
    const toFlow = flows.get(e.to);
    if (toFlow && serviceMap.has(e.from)) {
      toFlow.edgeIds.push(e.id);
      if (e.direction === "out" || e.direction === "both") toFlow.producers.add(e.from);
      if (e.direction === "in" || e.direction === "both") toFlow.consumers.add(e.from);
    }
    const fromFlow = flows.get(e.from);
    if (fromFlow && serviceMap.has(e.to)) {
      fromFlow.edgeIds.push(e.id);
      if (e.direction === "out" || e.direction === "both") fromFlow.consumers.add(e.to);
      if (e.direction === "in" || e.direction === "both") fromFlow.producers.add(e.to);
    }
  }

  const out: HeuristicFinding[] = [];
  for (const [resId, f] of flows) {
    const pCount = f.producers.size;
    const cCount = f.consumers.size;
    if (pCount > 0 && cCount > 0) continue;

    const res = resourceMap.get(resId)!;
    const cont = containerByResource.get(resId)!;
    const kindLabel = res.kind === "queue" ? "queue" : "topic";
    const nodeIds = [resId];
    let fact: string;
    let evidence: string[];
    let confidence: number;

    if (pCount === 0 && cCount === 0) {
      fact = `No producers or consumers observed for ${kindLabel} "${res.name}" in ${cont.name}.`;
      evidence = [
        `Resource "${res.name}" exists in ${cont.name} with 0 incoming and 0 outgoing service edges.`,
      ];
      confidence = 0.68;
    } else if (pCount > 0 && cCount === 0) {
      const names = sortedServiceNames(f.producers, serviceMap);
      for (const id of f.producers) nodeIds.push(id);
      fact = `${capitalize(kindLabel)} "${res.name}" in ${cont.name} has ${pCount} producer(s) (${names.join(", ")}) and 0 observed consumers.`;
      evidence = [`Producers: ${names.join(", ")}`, "Observed consumers: none"];
      confidence = 0.86;
    } else {
      const names = sortedServiceNames(f.consumers, serviceMap);
      for (const id of f.consumers) nodeIds.push(id);
      fact = `${capitalize(kindLabel)} "${res.name}" in ${cont.name} has ${cCount} consumer(s) (${names.join(", ")}) and 0 observed producers.`;
      evidence = ["Observed producers: none", `Consumers: ${names.join(", ")}`];
      confidence = 0.84;
    }

    nodeIds.sort((a, b) => a.localeCompare(b));
    out.push({
      id: `finding:orphan_resource:${resId}`,
      kind: "orphan_resource",
      title: `Orphan ${capitalize(kindLabel)}: ${res.name}`,
      fact,
      confidence,
      confidenceLevel: confidenceBucket(confidence),
      evidence,
      nodeIds,
      edgeIds: f.edgeIds,
    });
  }
  return out;
}

const MAX_CYCLE_DFS_VISITS = 50_000;
const MAX_CYCLE_FINDINGS = 200;

interface CycleHop {
  to: string;
  viaResId?: string;
  edgeIds: string[];
  sources: Source[];
}

function detectDistributedCycles(
  topo: Topology,
  serviceMap: Map<string, Service>,
  resourceMap: Map<string, Resource>
): HeuristicFinding[] {
  const adj = new Map<string, CycleHop[]>();
  const addHop = (from: string, hop: CycleHop) => {
    const list = adj.get(from) ?? [];
    list.push(hop);
    adj.set(from, list);
  };

  for (const e of topo.edges) {
    if (!serviceMap.has(e.from) || !serviceMap.has(e.to) || e.from === e.to) continue;
    if (e.direction === "out" || e.direction === "both") {
      addHop(e.from, { to: e.to, edgeIds: [e.id], sources: [e.source] });
    }
    if (e.direction === "in" || e.direction === "both") {
      addHop(e.to, { to: e.from, edgeIds: [e.id], sources: [e.source] });
    }
  }

  interface Participant {
    svcId: string;
    edgeId: string;
    source: Source;
  }
  const writers = new Map<string, Participant[]>();
  const readers = new Map<string, Participant[]>();
  const push = (map: Map<string, Participant[]>, key: string, item: Participant) => {
    const list = map.get(key) ?? [];
    list.push(item);
    map.set(key, list);
  };

  for (const e of topo.edges) {
    if (resourceMap.has(e.to) && serviceMap.has(e.from)) {
      if (e.direction === "out" || e.direction === "both") {
        push(writers, e.to, { svcId: e.from, edgeId: e.id, source: e.source });
      }
      if (e.direction === "in" || e.direction === "both") {
        push(readers, e.to, { svcId: e.from, edgeId: e.id, source: e.source });
      }
    }
    if (resourceMap.has(e.from) && serviceMap.has(e.to)) {
      if (e.direction === "out" || e.direction === "both") {
        push(readers, e.from, { svcId: e.to, edgeId: e.id, source: e.source });
      }
      if (e.direction === "in" || e.direction === "both") {
        push(writers, e.from, { svcId: e.to, edgeId: e.id, source: e.source });
      }
    }
  }

  for (const [resId, wList] of writers) {
    const rList = readers.get(resId) ?? [];
    for (const w of wList) {
      for (const r of rList) {
        if (w.svcId === r.svcId) continue;
        addHop(w.svcId, {
          to: r.svcId,
          viaResId: resId,
          edgeIds: [w.edgeId, r.edgeId],
          sources: [w.source, r.source],
        });
      }
    }
  }

  const svcIds = Array.from(serviceMap.keys()).sort((a, b) => a.localeCompare(b));
  const seenKeys = new Set<string>();
  const out: HeuristicFinding[] = [];
  let visits = 0;

  for (const start of svcIds) {
    if (visits >= MAX_CYCLE_DFS_VISITS || out.length >= MAX_CYCLE_FINDINGS) {
      break;
    }
    const visited = new Set<string>([start]);
    const usedEdges = new Set<string>();
    const dfs = (curr: string, path: string[], hops: CycleHop[]) => {
      if (path.length > 6 || visits >= MAX_CYCLE_DFS_VISITS || out.length >= MAX_CYCLE_FINDINGS) {
        return;
      }
      for (const h of adj.get(curr) ?? []) {
        if (visits >= MAX_CYCLE_DFS_VISITS || out.length >= MAX_CYCLE_FINDINGS) {
          return;
        }
        visits += 1;
        // Prevent traversing the same underlying edge twice (e.g., bidirectional edge e1 -> e1).
        if (h.edgeIds.some((eid) => usedEdges.has(eid))) {
          continue;
        }
        if (h.to === start && path.length >= 2) {
          const cycleNodes = [...path];
          const cycleHops = [...hops, h];
          const key = canonicalCycleKey(cycleNodes);
          if (seenKeys.has(key)) continue;
          seenKeys.add(key);

          const nodeSet = new Set<string>();
          const edgeSet = new Set<string>();
          const evidence: string[] = [];
          const chainParts: string[] = [];
          let hasRuntime = false;

          for (let i = 0; i < cycleNodes.length; i += 1) {
            const svcId = cycleNodes[i];
            const hop = cycleHops[i];
            nodeSet.add(svcId);
            const fromName = serviceMap.get(svcId)?.name ?? svcId;
            const toName = serviceMap.get(hop.to)?.name ?? hop.to;
            chainParts.push(fromName);
            if (hop.viaResId) {
              nodeSet.add(hop.viaResId);
              const resName = resourceMap.get(hop.viaResId)?.name ?? hop.viaResId;
              evidence.push(`${fromName} -> ${resName} -> ${toName}`);
            } else {
              evidence.push(`${fromName} -> ${toName} (direct)`);
            }
            for (const eid of hop.edgeIds) edgeSet.add(eid);
            for (const src of hop.sources) {
              if (src === "otlp" || src === "scrape") hasRuntime = true;
            }
          }
          chainParts.push(serviceMap.get(cycleNodes[0])?.name ?? cycleNodes[0]);

          const confidence = hasRuntime ? 0.9 : 0.75;
          out.push({
            id: `finding:distributed_cycle:${key}`,
            kind: "distributed_cycle",
            title: `Distributed Cycle (${cycleNodes.length} services)`,
            fact: `Directed dependency cycle observed: ${chainParts.join(" → ")}.`,
            confidence,
            confidenceLevel: confidenceBucket(confidence),
            evidence,
            nodeIds: Array.from(nodeSet).sort((a, b) => a.localeCompare(b)),
            edgeIds: Array.from(edgeSet).sort((a, b) => a.localeCompare(b)),
          });
          continue;
        }
        if (h.to < start || visited.has(h.to)) continue;
        visited.add(h.to);
        for (const eid of h.edgeIds) usedEdges.add(eid);
        dfs(h.to, [...path, h.to], [...hops, h]);
        for (const eid of h.edgeIds) usedEdges.delete(eid);
        visited.delete(h.to);
      }
    };
    dfs(start, [start], []);
  }
  return out;
}

function detectHighBlastRadius(
  topo: Topology,
  serviceMap: Map<string, Service>,
  resourceMap: Map<string, Resource>,
  containerMap: Map<string, Container>,
  containerByResource: Map<string, Container>
): HeuristicFinding[] {
  const resServices = new Map<string, Set<string>>();
  const resEdges = new Map<string, string[]>();
  const contServices = new Map<string, Set<string>>();
  const contEdges = new Map<string, string[]>();

  const addEntry = (
    svcMap: Map<string, Set<string>>,
    edgeMap: Map<string, string[]>,
    targetId: string,
    svcId: string,
    edgeId: string
  ) => {
    const set = svcMap.get(targetId) ?? new Set<string>();
    set.add(svcId);
    svcMap.set(targetId, set);
    const edges = edgeMap.get(targetId) ?? [];
    edges.push(edgeId);
    edgeMap.set(targetId, edges);
  };

  for (const e of topo.edges) {
    if (resourceMap.has(e.to) && serviceMap.has(e.from)) {
      addEntry(resServices, resEdges, e.to, e.from, e.id);
    } else if (resourceMap.has(e.from) && serviceMap.has(e.to)) {
      addEntry(resServices, resEdges, e.from, e.to, e.id);
    }

    if (containerMap.has(e.to) && serviceMap.has(e.from)) {
      const cont = containerMap.get(e.to)!;
      if (INFRA_CONTAINER_KINDS.has(cont.kind)) {
        addEntry(contServices, contEdges, e.to, e.from, e.id);
      }
    } else if (containerMap.has(e.from) && serviceMap.has(e.to)) {
      const cont = containerMap.get(e.from)!;
      if (INFRA_CONTAINER_KINDS.has(cont.kind)) {
        addEntry(contServices, contEdges, e.from, e.to, e.id);
      }
    }
  }

  const out: HeuristicFinding[] = [];
  for (const [resId, svcs] of resServices) {
    if (svcs.size < 2) continue;
    const res = resourceMap.get(resId)!;
    const cont = containerByResource.get(resId)!;
    const names = sortedServiceNames(svcs, serviceMap);
    const nodeIds = [resId, ...Array.from(svcs)].sort((a, b) => a.localeCompare(b));
    const confidence = svcs.size >= 3 ? 0.94 : 0.85;
    out.push({
      id: `finding:high_blast_radius:${resId}`,
      kind: "high_blast_radius",
      title: `Cross-Service Blast Radius: ${res.name}`,
      fact: `Changes to ${res.kind} "${res.name}" (${cont.name}) directly affect ${names.length} services: ${names.join(", ")}.`,
      confidence,
      confidenceLevel: confidenceBucket(confidence),
      evidence: [
        `Affected services (${names.length}): ${names.join(", ")}`,
        `Container: ${cont.name} (${cont.kind})`,
      ],
      nodeIds,
      edgeIds: resEdges.get(resId) ?? [],
    });
  }

  for (const [contId, svcs] of contServices) {
    if (svcs.size < 2) continue;
    const cont = containerMap.get(contId)!;
    const names = sortedServiceNames(svcs, serviceMap);
    const nodeIds = [contId, ...Array.from(svcs)].sort((a, b) => a.localeCompare(b));
    const confidence = svcs.size >= 3 ? 0.9 : 0.78;
    out.push({
      id: `finding:high_blast_radius:${contId}`,
      kind: "high_blast_radius",
      title: `Shared Infrastructure: ${cont.name}`,
      fact: `${names.length} services (${names.join(", ")}) connect directly to shared ${cont.kind} container "${cont.name}".`,
      confidence,
      confidenceLevel: confidenceBucket(confidence),
      evidence: [
        `Connected services (${names.length}): ${names.join(", ")}`,
        `Container: ${cont.name} (${cont.kind})`,
      ],
      nodeIds,
      edgeIds: contEdges.get(contId) ?? [],
    });
  }

  return out;
}

function detectUnownedServices(topology: Topology): HeuristicFinding[] {
  let total = 0;
  const unowned: Service[] = [];
  for (const s of topology.services) {
    if (s.id.startsWith("svc:ingress-")) continue;
    total += 1;
    if (!s.owner || s.owner.trim() === "") {
      unowned.push(s);
    }
  }
  if (unowned.length === 0) return [];
  unowned.sort((a, b) => (a.name !== b.name ? a.name.localeCompare(b.name) : a.id.localeCompare(b.id)));

  const nodeIds = unowned.map((s) => s.id);
  const preview = unowned.slice(0, 5).map((s) => s.name);
  const summaryNames =
    unowned.length > 5 ? `${preview.join(", ")} +${unowned.length - 5} more` : preview.join(", ");

  const maxEvidence = 12;
  const evidence = unowned
    .slice(0, maxEvidence)
    .map((s) => `${s.name} (source: ${s.source}) has no assigned owner`);
  if (unowned.length > maxEvidence) {
    evidence.push(`...and ${unowned.length - maxEvidence} more unowned services`);
  }

  return [
    {
      id: "finding:unowned_service:summary",
      kind: "unowned_service",
      title: `Unowned Services (${unowned.length} of ${total})`,
      fact: `${unowned.length} services lack an assigned owner (${summaryNames}). Assign owners via CODEOWNERS, Backstage catalog-info.yaml, or the Inspector Owner field.`,
      confidence: 0.75,
      confidenceLevel: "medium",
      evidence,
      nodeIds,
      edgeIds: [],
    },
  ];
}

interface EvaluableNode {
  id: string;
  name: string;
  kind: string;
  containerKind?: ContainerKind;
  archetype: NodeArchetype;
  profile: ResolvedNodeSimProfile;
  presetId?: string;
  zone?: string;
}

function collectEvaluableNodes(
  topo: Topology,
  board: DraftOverlay
): {
  nodes: EvaluableNode[];
  nodeById: Map<string, EvaluableNode>;
} {
  const profiles = extractBoardSimProfiles(board);
  const meta = extractBoardNodeMeta(board);
  const nodes: EvaluableNode[] = [];
  const nodeById = new Map<string, EvaluableNode>();

  const pushNode = (id: string, name: string, kind: string, containerKind?: ContainerKind) => {
    const presetId = meta[id]?.presetId;
    const zone = meta[id]?.zone?.trim() || undefined;
    const node: EvaluableNode = {
      id,
      name,
      kind,
      containerKind,
      archetype: resolveNodeArchetype(kind, containerKind, presetId),
      profile: resolveProfile(kind, containerKind, profiles[id], presetId),
      presetId,
      zone,
    };
    nodes.push(node);
    nodeById.set(id, node);
  };

  for (const s of topo.services) {
    pushNode(s.id, s.name, "service", undefined);
  }
  for (const c of topo.containers) {
    if ((c.kind as string) === "domain") continue;
    pushNode(c.id, c.name, c.kind, c.kind);
    for (const r of c.resources) {
      pushNode(r.id, r.name, r.kind, c.kind);
    }
  }

  return { nodes, nodeById };
}

function detectSinglePointsOfFailure(
  topo: Topology,
  _serviceMap: Map<string, Service>,
  _resourceMap: Map<string, Resource>,
  containerMap: Map<string, Container>,
  _containerByResource: Map<string, Container>,
  board: DraftOverlay
): HeuristicFinding[] {
  const { nodes, nodeById } = collectEvaluableNodes(topo, board);
  const inNeighbors = new Map<string, Set<string>>();
  const outNeighbors = new Map<string, Set<string>>();
  const incomingEdgeIds = new Map<string, Set<string>>();

  const addDirected = (from: string, to: string, edgeId: string) => {
    let outs = outNeighbors.get(from);
    if (!outs) {
      outs = new Set();
      outNeighbors.set(from, outs);
    }
    outs.add(to);

    let ins = inNeighbors.get(to);
    if (!ins) {
      ins = new Set();
      inNeighbors.set(to, ins);
    }
    ins.add(from);

    let eids = incomingEdgeIds.get(to);
    if (!eids) {
      eids = new Set();
      incomingEdgeIds.set(to, eids);
    }
    eids.add(edgeId);
  };

  for (const e of topo.edges) {
    if (e.kind === "replication" || e.from === e.to) continue;
    if (e.direction === "out" || e.direction === "both") {
      addDirected(e.from, e.to, e.id);
    }
    if (e.direction === "in" || e.direction === "both") {
      addDirected(e.to, e.from, e.id);
    }
  }

  const out: HeuristicFinding[] = [];
  for (const node of nodes) {
    if (
      node.archetype === "entry" ||
      node.presetId === "dlq" ||
      node.profile.role === "replica" ||
      node.profile.replicas > 1
    ) {
      continue;
    }

    const container = containerMap.get(node.id);
    if (
      container &&
      container.resources.length > 0 &&
      container.resources.every((r) => nodeById.get(r.id)?.profile.role === "replica")
    ) {
      continue;
    }

    const inSet = inNeighbors.get(node.id);
    const outSet = outNeighbors.get(node.id);
    const inCount = inSet?.size ?? 0;
    const outCount = outSet?.size ?? 0;
    const distinctPeers = new Set([...(inSet ?? []), ...(outSet ?? [])]).size;

    const isSpof =
      ((node.archetype === "router" ||
        node.archetype === "broker" ||
        node.archetype === "datastore") &&
        inCount >= 1) ||
      (node.archetype === "compute" &&
        ((inCount >= 1 && outCount >= 1 && distinctPeers >= 2) || inCount >= 2));

    if (!isSpof) continue;

    // Router-redundancy exemption: skip nodes where every caller is a router fanning out to >= 2 targets.
    if (inSet && inCount >= 1) {
      const behindRedundantRouters = Array.from(inSet).every((inId) => {
        const caller = nodeById.get(inId);
        if (!caller || caller.archetype !== "router") return false;
        return (outNeighbors.get(inId)?.size ?? 0) >= 2;
      });
      if (behindRedundantRouters) continue;
    }

    const confidence =
      inCount >= 2 || node.archetype === "router" || node.archetype === "datastore" ? 0.88 : 0.78;
    const edgeIds = Array.from(incomingEdgeIds.get(node.id) ?? []).sort((a, b) =>
      a.localeCompare(b)
    );
    out.push({
      id: `finding:single_point_of_failure:${node.id}`,
      kind: "single_point_of_failure",
      title: `Single Point of Failure: ${node.name}`,
      fact: `${node.name} (${node.kind}, ${node.archetype}) runs with replicas=${node.profile.replicas} and serves ${inCount} incoming and ${outCount} outgoing non-replication dependency link(s).`,
      confidence,
      confidenceLevel: confidenceBucket(confidence),
      evidence: [
        `Replicas: ${node.profile.replicas}`,
        `Archetype: ${node.archetype} (kind: ${node.kind})`,
        `Dependencies: ${inCount} incoming, ${outCount} outgoing`,
      ],
      nodeIds: [node.id],
      edgeIds,
    });
  }

  return out;
}

function detectHotShardRisks(
  topo: Topology,
  _serviceMap: Map<string, Service>,
  _resourceMap: Map<string, Resource>,
  _containerMap: Map<string, Container>,
  _containerByResource: Map<string, Container>,
  board: DraftOverlay
): HeuristicFinding[] {
  const { nodes } = collectEvaluableNodes(topo, board);
  const out: HeuristicFinding[] = [];

  for (const node of nodes) {
    const shards = node.profile.shards ?? 1;
    const skew = node.profile.hotShardSkew ?? 0;
    if (shards <= 1 || skew < 0.5) continue;

    const skewPct = Math.round(skew * 100);
    const idealPct = Math.round(100 / shards);
    const confidence = skew >= 0.7 ? 0.92 : 0.8;

    out.push({
      id: `finding:hot_shard_risk:${node.id}`,
      kind: "hot_shard_risk",
      title: `Hot Shard Skew Risk: ${node.name}`,
      fact: `${node.name} is configured with ${shards} shards and ${skewPct}% traffic hitting the hottest shard (ideal uniform share: ${idealPct}%).`,
      confidence,
      confidenceLevel: confidenceBucket(confidence),
      evidence: [
        `Shards: ${shards}`,
        `Hot shard skew: ${skewPct}%`,
        `Ideal uniform share: ${idealPct}%`,
      ],
      nodeIds: [node.id],
      edgeIds: [],
    });
  }

  return out;
}

function detectSingleAzExposure(
  topo: Topology,
  _serviceMap: Map<string, Service>,
  _resourceMap: Map<string, Resource>,
  _containerMap: Map<string, Container>,
  containerByResource: Map<string, Container>,
  board: DraftOverlay
): HeuristicFinding[] {
  const { nodes, nodeById } = collectEvaluableNodes(topo, board);
  const zonedNodes = nodes.filter((n) => {
    if (n.archetype === "entry" || !n.zone || n.zone.trim() === "") return false;
    const parentContainer = containerByResource.get(n.id);
    if (parentContainer) {
      const parentNode = nodeById.get(parentContainer.id);
      if (
        parentNode?.zone &&
        parentNode.zone.trim().toUpperCase() === n.zone.trim().toUpperCase()
      ) {
        return false;
      }
    }
    return true;
  });
  if (zonedNodes.length < 2) return [];

  const uniqueZones = new Set<string>();
  for (const n of zonedNodes) {
    uniqueZones.add(n.zone!.trim().toUpperCase());
  }
  if (uniqueZones.size !== 1) return [];

  const displayZone = Array.from(uniqueZones)[0];
  zonedNodes.sort((a, b) => (a.name !== b.name ? a.name.localeCompare(b.name) : a.id.localeCompare(b.id)));

  const nodeIds = zonedNodes.map((n) => n.id).sort((a, b) => a.localeCompare(b));
  const preview = zonedNodes.slice(0, 5).map((n) => n.name);
  const summaryNames =
    zonedNodes.length > 5 ? `${preview.join(", ")} +${zonedNodes.length - 5} more` : preview.join(", ");

  const maxEvidence = 12;
  const evidence = zonedNodes
    .slice(0, maxEvidence)
    .map((n) => `${n.name} (${n.kind}) is deployed in ${n.zone}`);
  if (zonedNodes.length > maxEvidence) {
    evidence.push(`...and ${zonedNodes.length - maxEvidence} more components in ${displayZone}`);
  }

  const confidence = zonedNodes.length >= 3 ? 0.9 : 0.78;
  return [
    {
      id: "finding:single_az_exposure:summary",
      kind: "single_az_exposure",
      title: `Single Availability Zone Exposure (${displayZone})`,
      fact: `${zonedNodes.length} zoned components (${summaryNames}) are all placed in availability zone ${displayZone} with no redundancy in another zone.`,
      confidence,
      confidenceLevel: confidenceBucket(confidence),
      evidence,
      nodeIds,
      edgeIds: [],
    },
  ];
}

const MAX_CHAIN_HOPS = 6;
const MAX_CHAIN_VISITS = 10_000;
const MAX_CHAIN_FINDINGS = 50;

const WRITE_VERB_RE =
  /\b(INSERT|UPDATE|DELETE|WRITE|UPSERT|SAVE|PUT|POST|CREATE|INDEX|MUTATE|SET|PUBLISH|PRODUCE|EMIT|SEND|APPEND|PERSIST|COMMIT|SYNC)\b/i;
const READ_ONLY_VERB_RE =
  /\b(SELECT|READ|QUERY|GET|FIND|SEARCH|FETCH|LOOKUP|SCAN|CONSUME|SUBSCRIBE|SUB|POLL|PULL|LISTEN)\b/i;

interface ResolvedDirectedEdge {
  edge: Edge;
  from: string;
  to: string;
  isSync: boolean;
  timeoutMs?: number;
  resilience?: StressEdgeMeta["resilience"];
}

function resolveDirectedBoardEdges(
  topo: Topology,
  board: DraftOverlay
): ResolvedDirectedEdge[] {
  const edgeMeta = extractBoardEdgeMeta(board);
  const out: ResolvedDirectedEdge[] = [];

  for (const e of topo.edges) {
    if (e.from === e.to) continue;
    const meta = edgeMeta[e.id];
    const isSync =
      meta?.sync !== undefined
        ? meta.sync
        : e.kind !== "queue" && e.kind !== "replication";
    const timeoutMs =
      meta?.timeoutMs !== undefined && meta.timeoutMs > 0 ? meta.timeoutMs : undefined;
    const resilience = meta?.resilience;

    if (e.direction === "out" || e.direction === "both") {
      out.push({ edge: e, from: e.from, to: e.to, isSync, timeoutMs, resilience });
    }
    if (e.direction === "in" || e.direction === "both") {
      out.push({ edge: e, from: e.to, to: e.from, isSync, timeoutMs, resilience });
    }
  }

  out.sort((a, b) => {
    if (a.from !== b.from) return a.from.localeCompare(b.from);
    if (a.to !== b.to) return a.to.localeCompare(b.to);
    return a.edge.id.localeCompare(b.edge.id);
  });

  return out;
}

function detectRetryStormRisks(
  topo: Topology,
  board: DraftOverlay
): HeuristicFinding[] {
  const { nodeById } = collectEvaluableNodes(topo, board);
  const nameOf = (id: string) => nodeById.get(id)?.name ?? id;

  interface EligibleRetryEdge extends ResolvedDirectedEdge {
    maxAttempts: number;
    budgetFraction?: number;
    factor: number;
  }

  const eligibleEdges: EligibleRetryEdge[] = [];
  for (const de of resolveDirectedBoardEdges(topo, board)) {
    if (!de.isSync) continue;
    const retry = de.resilience?.retry;
    if (!retry || retry.maxAttempts < 1) continue;
    if (de.resilience?.circuitBreaker?.enabled === true) continue;
    const factor =
      1 +
      (retry.budgetFraction !== undefined
        ? Math.min(retry.maxAttempts, retry.budgetFraction)
        : retry.maxAttempts);
    eligibleEdges.push({
      ...de,
      maxAttempts: retry.maxAttempts,
      budgetFraction: retry.budgetFraction,
      factor,
    });
  }

  if (eligibleEdges.length === 0) return [];

  const adj = new Map<string, EligibleRetryEdge[]>();
  const inDegree = new Map<string, number>();
  const sourceNodeSet = new Set<string>();

  for (const e of eligibleEdges) {
    sourceNodeSet.add(e.from);
    if (!inDegree.has(e.from)) inDegree.set(e.from, 0);
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
    const list = adj.get(e.from) ?? [];
    list.push(e);
    adj.set(e.from, list);
  }

  const sortedSources = Array.from(sourceNodeSet).sort((a, b) => a.localeCompare(b));
  const zeroInSources = sortedSources.filter((id) => (inDegree.get(id) ?? 0) === 0);
  const startOrder = [
    ...zeroInSources,
    ...sortedSources.filter((id) => (inDegree.get(id) ?? 0) > 0),
  ];

  const out: HeuristicFinding[] = [];
  const seenChainKeys = new Set<string>();
  const coveredEdgeIds = new Set<string>();
  const visitedNodes = new Set<string>();
  let visits = 0;

  const emitChain = (pathNodes: string[], pathEdges: EligibleRetryEdge[], productFactor: number) => {
    if (pathEdges.length < 2 || productFactor < 4) return;
    if (out.length >= MAX_CHAIN_FINDINGS) return;

    const edgeIds = Array.from(new Set(pathEdges.map((e) => e.edge.id))).sort((a, b) =>
      a.localeCompare(b)
    );
    const key = edgeIds.join("|");
    if (seenChainKeys.has(key)) return;
    seenChainKeys.add(key);

    for (const eid of edgeIds) coveredEdgeIds.add(eid);

    const nodeIds = Array.from(new Set(pathNodes)).sort((a, b) => a.localeCompare(b));
    const chainNames = pathNodes.map(nameOf).join(" → ");
    const amp = Number(productFactor.toFixed(1));
    const confidence = productFactor >= 6 ? 0.94 : 0.85;
    const evidence = pathEdges.map((e) => {
      const budgetDesc =
        e.budgetFraction !== undefined
          ? `, budget=${Math.round(e.budgetFraction * 100)}%`
          : ", no budget cap";
      return `${nameOf(e.from)} → ${nameOf(e.to)}: maxAttempts=${e.maxAttempts}${budgetDesc} (${Number(e.factor.toFixed(2))}x)`;
    });

    out.push({
      id: `finding:retry_storm_risk:chain:${key}`,
      kind: "retry_storm_risk",
      title: `Nested Retry Storm Chain (${pathEdges.length} hops)`,
      fact: `Retry chain ${chainNames} compounds downstream retries without a Circuit Breaker or tight retry budget, reaching ~${amp}x worst-case amplification.`,
      confidence,
      confidenceLevel: confidenceBucket(confidence),
      evidence,
      nodeIds,
      edgeIds,
    });
  };

  for (const start of startOrder) {
    if (visits >= MAX_CHAIN_VISITS || out.length >= MAX_CHAIN_FINDINGS) break;
    if ((inDegree.get(start) ?? 0) > 0 && visitedNodes.has(start)) continue;

    const pathNodeSet = new Set<string>([start]);
    const usedEdgeIds = new Set<string>();

    const dfs = (
      curr: string,
      pathNodes: string[],
      pathEdges: EligibleRetryEdge[],
      productFactor: number
    ) => {
      if (visits >= MAX_CHAIN_VISITS || out.length >= MAX_CHAIN_FINDINGS) return;
      visitedNodes.add(curr);

      const neighbors = adj.get(curr) ?? [];
      let extended = false;

      if (pathEdges.length < MAX_CHAIN_HOPS) {
        for (const e of neighbors) {
          if (visits >= MAX_CHAIN_VISITS || out.length >= MAX_CHAIN_FINDINGS) return;
          if (usedEdgeIds.has(e.edge.id)) continue;

          if (e.to === start && pathEdges.length >= 1) {
            visits += 1;
            extended = true;
            emitChain([...pathNodes, start], [...pathEdges, e], productFactor * e.factor);
            continue;
          }

          if (pathNodeSet.has(e.to)) {
            const cycleIdx = pathNodes.indexOf(e.to);
            if (cycleIdx !== -1) {
              visits += 1;
              const cycleEdges = [...pathEdges.slice(cycleIdx), e];
              if (cycleEdges.length >= 2) {
                const cycleFactor = cycleEdges.reduce((acc, ce) => acc * ce.factor, 1);
                if (cycleFactor >= 4) {
                  emitChain([...pathNodes.slice(cycleIdx), e.to], cycleEdges, cycleFactor);
                }
              }
            }
            continue;
          }
          visits += 1;
          extended = true;
          pathNodeSet.add(e.to);
          usedEdgeIds.add(e.edge.id);
          dfs(e.to, [...pathNodes, e.to], [...pathEdges, e], productFactor * e.factor);
          usedEdgeIds.delete(e.edge.id);
          pathNodeSet.delete(e.to);
        }
      }

      if (!extended) {
        emitChain(pathNodes, pathEdges, productFactor);
      }
    };

    dfs(start, [start], [], 1);
  }

  // Single-edge unbounded retry detection (unique underlying edges, sorted by edge.id).
  const uniqueEligibleById = new Map<string, EligibleRetryEdge>();
  for (const e of eligibleEdges) {
    if (!uniqueEligibleById.has(e.edge.id)) {
      uniqueEligibleById.set(e.edge.id, e);
    }
  }
  const sortedUniqueIds = Array.from(uniqueEligibleById.keys()).sort((a, b) => a.localeCompare(b));

  for (const eid of sortedUniqueIds) {
    if (out.length >= MAX_CHAIN_FINDINGS) break;
    if (coveredEdgeIds.has(eid)) continue;
    const e = uniqueEligibleById.get(eid)!;
    if (e.maxAttempts < 2) continue;
    if (e.budgetFraction !== undefined && e.budgetFraction <= 0.3) continue;

    const fromName = nameOf(e.from);
    const toName = nameOf(e.to);
    const confidence = e.maxAttempts >= 3 ? 0.9 : 0.8;
    const budgetEvidence =
      e.budgetFraction !== undefined
        ? `Retry budget: ${Math.round(e.budgetFraction * 100)}% (> 30% threshold)`
        : "Retry budget: unset (unbounded)";

    out.push({
      id: `finding:retry_storm_risk:edge:${eid}`,
      kind: "retry_storm_risk",
      title: `Unbounded Retry Risk: ${fromName} → ${toName}`,
      fact: `${fromName} → ${toName} configures ${e.maxAttempts} retries without a Circuit Breaker or retry budget (<= 30%), risking up to ${e.maxAttempts + 1}x load amplification during downstream failures.`,
      confidence,
      confidenceLevel: confidenceBucket(confidence),
      evidence: [
        `Edge: ${fromName} → ${toName}`,
        `maxAttempts: ${e.maxAttempts} (up to ${e.maxAttempts + 1}x total attempts)`,
        budgetEvidence,
        "Circuit Breaker: disabled",
      ],
      nodeIds: Array.from(new Set([e.from, e.to])).sort((a, b) => a.localeCompare(b)),
      edgeIds: [eid],
    });
  }

  return out;
}

function detectTimeoutCascades(
  topo: Topology,
  board: DraftOverlay
): HeuristicFinding[] {
  const { nodeById } = collectEvaluableNodes(topo, board);
  const nameOf = (id: string) => nodeById.get(id)?.name ?? id;
  const directedEdges = resolveDirectedBoardEdges(topo, board);

  const out: HeuristicFinding[] = [];
  const coveredEdgeIds = new Set<string>();

  // Case 1 — Inverted / tight timeout hierarchy on sync pairs e1: A -> B, e2: B -> C.
  const syncTimeoutOut = new Map<string, ResolvedDirectedEdge[]>();
  const syncTimeoutEdges: ResolvedDirectedEdge[] = [];
  for (const de of directedEdges) {
    if (!de.isSync || de.timeoutMs === undefined) continue;
    syncTimeoutEdges.push(de);
    const list = syncTimeoutOut.get(de.from) ?? [];
    list.push(de);
    syncTimeoutOut.set(de.from, list);
  }

  const seenBudgetPairs = new Set<string>();
  for (const e1 of syncTimeoutEdges) {
    for (const e2 of syncTimeoutOut.get(e1.to) ?? []) {
      if (e1.edge.id === e2.edge.id) continue;
      if (out.length >= MAX_CHAIN_FINDINGS) break;
      const pairKey = `${e1.edge.id}:${e2.edge.id}`;
      if (seenBudgetPairs.has(pairKey)) continue;
      seenBudgetPairs.add(pairKey);

      const t1 = e1.timeoutMs!;
      const t2 = e2.timeoutMs!;
      const rawRetries = e2.resilience?.retry?.maxAttempts ?? 0;
      const downstreamRetries = rawRetries > 0 ? rawRetries : 0;
      const effectiveDownstreamTimeout = t2 * (1 + downstreamRetries);

      if (t1 <= effectiveDownstreamTimeout) {
        coveredEdgeIds.add(e1.edge.id);
        coveredEdgeIds.add(e2.edge.id);
        const aName = nameOf(e1.from);
        const bName = nameOf(e1.to);
        const cName = nameOf(e2.to);
        const confidence = t1 < effectiveDownstreamTimeout ? 0.92 : 0.88;
        const retrySuffix =
          downstreamRetries > 0
            ? ` (${t2}ms × ${1 + downstreamRetries} attempts with ${downstreamRetries} ${downstreamRetries === 1 ? "retry" : "retries"})`
            : "";
        out.push({
          id: `finding:timeout_cascade:budget:${pairKey}`,
          kind: "timeout_cascade",
          title: `Inverted Timeout Budget: ${aName} → ${bName} → ${cName}`,
          fact: `Upstream timeout ${t1}ms (${aName} → ${bName}) is <= effective downstream timeout ${effectiveDownstreamTimeout}ms (${bName} → ${cName})${retrySuffix}, so upstream times out before downstream finishes.`,
          confidence,
          confidenceLevel: confidenceBucket(confidence),
          evidence: [
            `Upstream ${aName} → ${bName}: timeoutMs=${t1}ms`,
            `Downstream ${bName} → ${cName}: timeoutMs=${t2}ms, maxAttempts=${downstreamRetries}, effective=${effectiveDownstreamTimeout}ms`,
          ],
          nodeIds: Array.from(new Set([e1.from, e1.to, e2.to])).sort((a, b) =>
            a.localeCompare(b)
          ),
          edgeIds: Array.from(new Set([e1.edge.id, e2.edge.id])).sort((a, b) =>
            a.localeCompare(b)
          ),
        });
      }
    }
  }

  // Case 2a — Unprotected deep sync chain (>= 3 consecutive sync hops).
  const isEntryOrEdgeCache = (id: string) => {
    const arch = nodeById.get(id)?.archetype;
    return arch === "entry" || arch === "edge_cache";
  };

  const unprotectedEdges = directedEdges.filter((de) => {
    if (!de.isSync) return false;
    if (de.timeoutMs !== undefined) return false;
    if (de.resilience?.circuitBreaker?.enabled === true) return false;
    if (isEntryOrEdgeCache(de.from) || isEntryOrEdgeCache(de.to)) return false;
    return true;
  });

  if (unprotectedEdges.length > 0) {
    const adj = new Map<string, ResolvedDirectedEdge[]>();
    const inDegree = new Map<string, number>();
    const sourceNodeSet = new Set<string>();

    for (const e of unprotectedEdges) {
      sourceNodeSet.add(e.from);
      if (!inDegree.has(e.from)) inDegree.set(e.from, 0);
      inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
      const list = adj.get(e.from) ?? [];
      list.push(e);
      adj.set(e.from, list);
    }

    const sortedSources = Array.from(sourceNodeSet).sort((a, b) => a.localeCompare(b));
    const zeroInSources = sortedSources.filter((id) => (inDegree.get(id) ?? 0) === 0);
    const startOrder = [
      ...zeroInSources,
      ...sortedSources.filter((id) => (inDegree.get(id) ?? 0) > 0),
    ];

    const seenChainKeys = new Set<string>();
    const visitedNodes = new Set<string>();
    let visits = 0;

    const emitUnprotectedChain = (pathNodes: string[], pathEdges: ResolvedDirectedEdge[]) => {
      if (pathEdges.length < 3 || out.length >= MAX_CHAIN_FINDINGS) return;
      const edgeIds = Array.from(new Set(pathEdges.map((e) => e.edge.id))).sort((a, b) =>
        a.localeCompare(b)
      );
      const key = edgeIds.join("|");
      if (seenChainKeys.has(key)) return;
      seenChainKeys.add(key);

      for (const eid of edgeIds) coveredEdgeIds.add(eid);

      const nodeIds = Array.from(new Set(pathNodes)).sort((a, b) => a.localeCompare(b));
      const chainNames = pathNodes.map(nameOf);
      const confidence = pathEdges.length >= 4 ? 0.88 : 0.82;

      out.push({
        id: `finding:timeout_cascade:chain:${key}`,
        kind: "timeout_cascade",
        title: `Unbounded Sync Call Chain (${pathEdges.length} hops)`,
        fact: `${pathEdges.length} consecutive synchronous hops (${chainNames.join(" → ")}) have neither timeoutMs nor a Circuit Breaker, exposing callers to cascading latency stalls.`,
        confidence,
        confidenceLevel: confidenceBucket(confidence),
        evidence: pathEdges.map(
          (e) => `${nameOf(e.from)} → ${nameOf(e.to)}: sync, no timeoutMs, no Circuit Breaker`
        ),
        nodeIds,
        edgeIds,
      });
    };

    for (const start of startOrder) {
      if (visits >= MAX_CHAIN_VISITS || out.length >= MAX_CHAIN_FINDINGS) break;
      if ((inDegree.get(start) ?? 0) > 0 && visitedNodes.has(start)) continue;

      const pathNodeSet = new Set<string>([start]);
      const usedEdgeIds = new Set<string>();

      const dfs = (
        curr: string,
        pathNodes: string[],
        pathEdges: ResolvedDirectedEdge[]
      ) => {
        if (visits >= MAX_CHAIN_VISITS || out.length >= MAX_CHAIN_FINDINGS) return;
        visitedNodes.add(curr);

        const neighbors = adj.get(curr) ?? [];
        let extended = false;

        if (pathEdges.length < MAX_CHAIN_HOPS) {
          for (const e of neighbors) {
            if (visits >= MAX_CHAIN_VISITS || out.length >= MAX_CHAIN_FINDINGS) return;
            if (usedEdgeIds.has(e.edge.id)) continue;

            if (e.to === start && pathEdges.length >= 2) {
              visits += 1;
              extended = true;
              emitUnprotectedChain([...pathNodes, start], [...pathEdges, e]);
              continue;
            }

            if (pathNodeSet.has(e.to)) {
              const cycleIdx = pathNodes.indexOf(e.to);
              if (cycleIdx !== -1) {
                visits += 1;
                const cycleEdges = [...pathEdges.slice(cycleIdx), e];
                if (cycleEdges.length >= 3) {
                  emitUnprotectedChain([...pathNodes.slice(cycleIdx), e.to], cycleEdges);
                } else if (cycleEdges.length === 2 && pathEdges.length + 1 >= 3) {
                  extended = true;
                  emitUnprotectedChain([...pathNodes, e.to], [...pathEdges, e]);
                }
              }
              continue;
            }
            visits += 1;
            extended = true;
            pathNodeSet.add(e.to);
            usedEdgeIds.add(e.edge.id);
            dfs(e.to, [...pathNodes, e.to], [...pathEdges, e]);
            usedEdgeIds.delete(e.edge.id);
            pathNodeSet.delete(e.to);
          }
        }

        if (!extended) {
          emitUnprotectedChain(pathNodes, pathEdges);
        }
      };

      dfs(start, [start], []);
    }
  }

  // Case 2b — Unprotected sync call to external 3rd-party API.
  const externalByEdgeId = new Map<string, ResolvedDirectedEdge>();
  for (const de of directedEdges) {
    if (!de.isSync) continue;
    if (de.timeoutMs !== undefined) continue;
    if (de.resilience?.circuitBreaker?.enabled === true) continue;
    if (nodeById.get(de.to)?.presetId !== "external-api") continue;
    if (!externalByEdgeId.has(de.edge.id)) {
      externalByEdgeId.set(de.edge.id, de);
    }
  }

  const sortedExternalIds = Array.from(externalByEdgeId.keys()).sort((a, b) =>
    a.localeCompare(b)
  );
  for (const eid of sortedExternalIds) {
    if (out.length >= MAX_CHAIN_FINDINGS) break;
    if (coveredEdgeIds.has(eid)) continue;
    const de = externalByEdgeId.get(eid)!;
    const fromName = nameOf(de.from);
    const toName = nameOf(de.to);
    out.push({
      id: `finding:timeout_cascade:external:${eid}`,
      kind: "timeout_cascade",
      title: `Unprotected External API Call: ${fromName} → ${toName}`,
      fact: `Synchronous call from ${fromName} to external dependency ${toName} lacks both a timeoutMs limit and a Circuit Breaker.`,
      confidence: 0.86,
      confidenceLevel: confidenceBucket(0.86),
      evidence: [
        `Edge: ${fromName} → ${toName} (external-api)`,
        "timeoutMs: unset",
        "Circuit Breaker: disabled",
      ],
      nodeIds: Array.from(new Set([de.from, de.to])).sort((a, b) => a.localeCompare(b)),
      edgeIds: [eid],
    });
  }

  return out;
}

function detectDualWriteHazards(
  topo: Topology,
  containerMap: Map<string, Container>,
  containerByResource: Map<string, Container>,
  board: DraftOverlay
): HeuristicFinding[] {
  const { nodeById } = collectEvaluableNodes(topo, board);
  const out: HeuristicFinding[] = [];

  const sortedServices = [...topo.services].sort((a, b) => a.id.localeCompare(b.id));

  for (const svc of sortedServices) {
    const svcNode = nodeById.get(svc.id);
    if (!svcNode || svcNode.archetype !== "compute") continue;

    interface WriteTarget {
      targetId: string;
      targetName: string;
      archetype: NodeArchetype;
      domainKey: string;
      edgeId: string;
      explicit: boolean;
      opsText: string;
    }

    const writes: WriteTarget[] = [];

    for (const e of topo.edges) {
      if (e.kind === "replication" || e.from === e.to) continue;

      let targetId = "";
      if (e.from === svc.id && (e.direction === "out" || e.direction === "both")) {
        targetId = e.to;
      } else if (e.to === svc.id && (e.direction === "in" || e.direction === "both")) {
        targetId = e.from;
      } else {
        continue;
      }

      const targetNode = nodeById.get(targetId);
      if (!targetNode) continue;
      if (targetNode.archetype !== "datastore" && targetNode.archetype !== "broker") continue;
      if (targetNode.presetId === "dlq") continue;
      if (targetNode.profile.role === "replica") continue;

      const cont = containerMap.get(targetId);
      if (
        cont &&
        cont.resources.length > 0 &&
        cont.resources.every((r) => nodeById.get(r.id)?.profile.role === "replica")
      ) {
        continue;
      }

      const opsText = (e.operations ?? []).join(" ").trim();
      let isWrite: boolean;
      let explicit: boolean;
      if (opsText && WRITE_VERB_RE.test(opsText)) {
        isWrite = true;
        explicit = true;
      } else if (opsText && READ_ONLY_VERB_RE.test(opsText)) {
        isWrite = false;
        explicit = false;
      } else {
        isWrite = true;
        explicit = false;
      }
      if (!isWrite) continue;

      const parentCont = containerByResource.get(targetId);
      let domainKey: string;
      if (parentCont) {
        if (!parentCont.id.startsWith("draft:auto-container:")) {
          domainKey = parentCont.id;
        } else if (targetNode.archetype === "datastore") {
          domainKey = targetId;
        } else {
          domainKey = parentCont.id;
        }
      } else {
        domainKey = targetId;
      }

      writes.push({
        targetId,
        targetName: targetNode.name,
        archetype: targetNode.archetype,
        domainKey,
        edgeId: e.id,
        explicit,
        opsText,
      });
    }

    const domainKeys = new Set(writes.map((w) => w.domainKey));
    if (domainKeys.size < 2) continue;

    const hasDatastore = writes.some((w) => w.archetype === "datastore");
    const hasBroker = writes.some((w) => w.archetype === "broker");
    const allExplicit = writes.every((w) => w.explicit);
    const confidence = (hasDatastore && hasBroker) || allExplicit ? 0.9 : 0.82;

    const targetNames = Array.from(new Set(writes.map((w) => w.targetName))).sort((a, b) =>
      a.localeCompare(b)
    );
    const nodeIds = Array.from(new Set([svc.id, ...writes.map((w) => w.targetId)])).sort(
      (a, b) => a.localeCompare(b)
    );
    const edgeIds = Array.from(new Set(writes.map((w) => w.edgeId))).sort((a, b) =>
      a.localeCompare(b)
    );
    const evidence = writes
      .map((w) => {
        const opDesc = w.opsText ? `op="${w.opsText}"` : "inferred write";
        return `${svc.name} → ${w.targetName} (${w.archetype}, domain=${w.domainKey}, ${opDesc})`;
      })
      .sort((a, b) => a.localeCompare(b));

    out.push({
      id: `finding:dual_write_hazard:${svc.id}`,
      kind: "dual_write_hazard",
      title: `Dual-Write Hazard: ${svc.name}`,
      fact: `${svc.name} writes directly to ${domainKeys.size} independent stateful targets (${targetNames.join(", ")}) without an outbox/CDC relay, risking partial updates and inconsistent state on failure.`,
      confidence,
      confidenceLevel: confidenceBucket(confidence),
      evidence,
      nodeIds,
      edgeIds,
    });
  }

  return out;
}

/**
 * Pure client-side structural heuristics mirroring backend AnalyzeHeuristics,
 * plus container-level blast radius detection for static Compose / Kubernetes maps.
 * When a DraftOverlay board is supplied, also runs System Design resilience detectors
 * (SPOF, hot shard skew, single-AZ exposure, retry storm risk, timeout cascade, and dual-write hazard).
 */
export function analyzeClientHeuristics(
  topology: Topology,
  board?: DraftOverlay | null
): HeuristicFinding[] {
  const serviceMap = new Map<string, Service>();
  for (const s of topology.services) {
    serviceMap.set(s.id, s);
  }

  const containerMap = new Map<string, Container>();
  const resourceMap = new Map<string, Resource>();
  const containerByResource = new Map<string, Container>();
  for (const c of topology.containers) {
    containerMap.set(c.id, c);
    for (const r of c.resources) {
      resourceMap.set(r.id, r);
      containerByResource.set(r.id, c);
    }
  }

  const findings: HeuristicFinding[] = [
    ...detectSharedDBTables(topology, serviceMap, resourceMap, containerByResource),
    ...detectOrphanResources(topology, serviceMap, resourceMap, containerByResource),
    ...detectDistributedCycles(topology, serviceMap, resourceMap),
    ...detectHighBlastRadius(topology, serviceMap, resourceMap, containerMap, containerByResource),
    ...detectUnownedServices(topology),
    ...(board
      ? [
          ...detectSinglePointsOfFailure(
            topology,
            serviceMap,
            resourceMap,
            containerMap,
            containerByResource,
            board
          ),
          ...detectHotShardRisks(
            topology,
            serviceMap,
            resourceMap,
            containerMap,
            containerByResource,
            board
          ),
          ...detectSingleAzExposure(
            topology,
            serviceMap,
            resourceMap,
            containerMap,
            containerByResource,
            board
          ),
          ...detectRetryStormRisks(topology, board),
          ...detectTimeoutCascades(topology, board),
          ...detectDualWriteHazards(topology, containerMap, containerByResource, board),
        ]
      : []),
  ];

  findings.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind.localeCompare(b.kind);
    if (a.confidence !== b.confidence) return b.confidence - a.confidence;
    return a.id.localeCompare(b.id);
  });

  return findings;
}
