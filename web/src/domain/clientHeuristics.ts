import { resolveNodeArchetype } from "./architecturePresets.ts";
import {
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

/**
 * Pure client-side structural heuristics mirroring backend AnalyzeHeuristics,
 * plus container-level blast radius detection for static Compose / Kubernetes maps.
 * When a DraftOverlay board is supplied, also runs System Design resilience detectors
 * (SPOF, hot shard skew, and single-AZ exposure).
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
