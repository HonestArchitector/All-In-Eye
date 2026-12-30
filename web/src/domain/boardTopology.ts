import type {
  Container,
  ContainerKind,
  DraftContainer,
  DraftContainerKind,
  DraftEdge,
  DraftNodeKind,
  DraftOverlay,
  Edge,
  EdgeKind,
  Resource,
  ResourceKind,
  Service,
  Topology,
} from "./types.ts";

/**
 * Returns true when a board represents a standalone/blank canvas independent of live topology.
 * Supports both legacy ("blank") and ecosystem ("standalone") mode values.
 */
export function isBlankBoardMode(board: Pick<DraftOverlay, "mode"> | null | undefined): boolean {
  return board?.mode === "blank" || board?.mode === "standalone";
}

function defaultContainerSpecForResource(kind: ResourceKind): {
  id: string;
  name: string;
  kind: ContainerKind;
} {
  switch (kind) {
    case "table":
    case "database":
      return { id: "draft:auto-container:postgres", name: "Database", kind: "postgres" };
    case "topic":
      return { id: "draft:auto-container:kafka", name: "Kafka", kind: "kafka" };
    case "queue":
      return { id: "draft:auto-container:rabbitmq", name: "RabbitMQ", kind: "rabbitmq" };
    case "cache":
      return { id: "draft:auto-container:redis", name: "Redis", kind: "redis" };
    case "endpoint":
      return { id: "draft:auto-container:http", name: "HTTP Gateway", kind: "http" };
  }
}

function isContainerKind(kind: DraftContainerKind): kind is ContainerKind {
  return kind !== "domain";
}

/**
 * Infers an EdgeKind for a DraftEdge using its explicit kind first, then target node/container kind,
 * then protocol heuristics.
 */
export function inferDraftEdgeKind(
  edge: DraftEdge,
  targetNodeKind?: DraftNodeKind | ResourceKind | "service",
  targetContainerKind?: DraftContainerKind
): EdgeKind {
  if (edge.kind) return edge.kind;

  const proto = (edge.protocol ?? "").toLowerCase();
  const label = (edge.label ?? "").toLowerCase();
  if (/\brepl(?:ica|icate|ication)?\b/.test(proto) || /\brepl(?:ica|icate|ication)?\b/.test(label)) {
    return "replication";
  }

  if (targetNodeKind === "table" || targetNodeKind === "database") return "db";
  if (targetNodeKind === "cache") return "cache";
  if (targetNodeKind === "topic" || targetNodeKind === "queue") return "queue";
  if (targetNodeKind === "endpoint" || targetNodeKind === "service") return "http";

  if (targetContainerKind === "postgres" || targetContainerKind === "mysql" || targetContainerKind === "mongodb") {
    return "db";
  }
  if (targetContainerKind === "redis") return "cache";
  if (targetContainerKind === "kafka" || targetContainerKind === "rabbitmq") return "queue";
  if (targetContainerKind === "http") return "http";

  if (proto.includes("postgres") || proto.includes("mysql") || proto.includes("mongo") || proto.includes("sql")) {
    return "db";
  }
  if (proto.includes("redis") || proto.includes("memcache")) return "cache";
  if (proto.includes("kafka") || proto.includes("amqp") || proto.includes("rabbit") || proto.includes("cdc")) {
    return "queue";
  }
  return "http";
}

/**
 * Pure converter translating a DraftOverlay (blank/standalone or fork/overlay) into a canonical Topology
 * suitable for analyzeClientHeuristics, computeBlastRadius, computeTopologyDiff, and future stress simulation.
 */
export function boardToTopology(board: DraftOverlay, liveBase?: Topology): Topology {
  const startEmpty = isBlankBoardMode(board) || !liveBase;
  const removedEdgeSet = new Set(board.removedEdges ?? []);

  const services: Service[] = [];
  const serviceIds = new Set<string>();
  const containers: Container[] = [];
  const containerMap = new Map<string, Container>();
  const resourceKindById = new Map<string, ResourceKind>();
  const draftContainerKindById = new Map<string, DraftContainerKind>();
  const nodeKindById = new Map<string, DraftNodeKind>();
  const edges: Edge[] = [];

  if (!startEmpty && liveBase) {
    for (const svc of liveBase.services) {
      services.push({ ...svc });
      serviceIds.add(svc.id);
      nodeKindById.set(svc.id, "service");
    }
    for (const cont of liveBase.containers) {
      const cloned: Container = {
        ...cont,
        resources: cont.resources.map((r) => ({ ...r })),
      };
      containers.push(cloned);
      containerMap.set(cloned.id, cloned);
      draftContainerKindById.set(cloned.id, cloned.kind);
      for (const r of cloned.resources) {
        resourceKindById.set(r.id, r.kind);
        nodeKindById.set(r.id, r.kind);
      }
    }
    for (const e of liveBase.edges) {
      if (!removedEdgeSet.has(e.id)) {
        edges.push({ ...e });
      }
    }
  }

  for (const dc of (board.addedContainers ?? []) as DraftContainer[]) {
    draftContainerKindById.set(dc.id, dc.kind);
    if (!isContainerKind(dc.kind)) continue;
    if (containerMap.has(dc.id)) continue;
    const created: Container = {
      id: dc.id,
      name: dc.name,
      kind: dc.kind,
      resources: [],
    };
    containers.push(created);
    containerMap.set(created.id, created);
  }

  const ensureContainerForResource = (resKind: ResourceKind, preferredContainerId?: string): Container => {
    if (preferredContainerId) {
      const existing = containerMap.get(preferredContainerId);
      if (existing) return existing;
    }
    const spec = defaultContainerSpecForResource(resKind);
    const existingAuto = containerMap.get(spec.id);
    if (existingAuto) return existingAuto;
    const created: Container = {
      id: spec.id,
      name: spec.name,
      kind: spec.kind,
      resources: [],
    };
    containers.push(created);
    containerMap.set(created.id, created);
    draftContainerKindById.set(created.id, created.kind);
    return created;
  };

  for (const dn of board.addedNodes ?? []) {
    nodeKindById.set(dn.id, dn.kind);
    if (dn.kind === "service") {
      if (serviceIds.has(dn.id)) continue;
      serviceIds.add(dn.id);
      services.push({
        id: dn.id,
        name: dn.name,
        source: "manual",
        hasSnapshot: false,
        lastSeen: board.updatedAt ?? "",
      });
    } else {
      const targetCont = ensureContainerForResource(dn.kind, dn.containerId);
      if (targetCont.resources.some((r) => r.id === dn.id)) continue;
      const resource: Resource = {
        id: dn.id,
        containerId: targetCont.id,
        name: dn.name,
        kind: dn.kind,
      };
      targetCont.resources.push(resource);
      resourceKindById.set(dn.id, dn.kind);
    }
  }

  for (const de of board.addedEdges ?? []) {
    const fromNodeKind = nodeKindById.get(de.from) ?? resourceKindById.get(de.from);
    const toNodeKind = nodeKindById.get(de.to) ?? resourceKindById.get(de.to);
    const fromContKind = draftContainerKindById.get(de.from);
    const toContKind = draftContainerKindById.get(de.to);
    // Prefer a resource/infra endpoint over a plain service endpoint when inferring edge kind
    // (e.g. topic -> service should be "queue", not "http").
    const inferredNodeKind =
      toNodeKind && toNodeKind !== "service"
        ? toNodeKind
        : fromNodeKind && fromNodeKind !== "service"
          ? fromNodeKind
          : toNodeKind;
    const inferredContKind = toContKind ?? fromContKind;
    edges.push({
      id: de.id,
      from: de.from,
      to: de.to,
      kind: inferDraftEdgeKind(de, inferredNodeKind, inferredContKind),
      protocol: de.protocol,
      direction: de.direction ?? "out",
      operations: de.label ? [de.label] : undefined,
      count: 1,
      source: "manual",
    });
  }

  return {
    schemaVersion: liveBase?.schemaVersion ?? "1.0.0",
    services,
    containers,
    edges,
  };
}
