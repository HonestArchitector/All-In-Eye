import type { DraftContainer, DraftEdge, DraftNode, DraftOverlay, Topology } from "./types.ts";

export interface BoardTemplate {
  id: string;
  name: string;
  description: string;
  build: (originX: number, originY: number, suffix: string) => {
    containers: DraftContainer[];
    nodes: DraftNode[];
    edges: DraftEdge[];
  };
}

export const BOARD_TEMPLATES: BoardTemplate[] = [
  {
    id: "service-pg-redis",
    name: "Microservice + PG + Redis",
    description: "Classic stateful API service with PostgreSQL table and Redis cache",
    build: (x, y, s) => {
      const svcId = `draft:svc-${s}`;
      const pgContId = `draft:cont-pg-${s}`;
      const pgTblId = `draft:tbl-${s}`;
      const redisContId = `draft:cont-redis-${s}`;
      const cacheId = `draft:cache-${s}`;
      return {
        containers: [
          { id: pgContId, name: "PostgreSQL", kind: "postgres", x: x + 312, y: y - 44, w: 224, h: 116 },
          { id: redisContId, name: "Redis", kind: "redis", x: x + 312, y: y + 116, w: 224, h: 116 },
        ],
        nodes: [
          { id: svcId, name: "Order Service", kind: "service", x, y: y + 60 },
          { id: pgTblId, name: "orders", kind: "table", containerId: pgContId, x: x + 342, y: y - 4 },
          { id: cacheId, name: "order:session", kind: "cache", containerId: redisContId, x: x + 342, y: y + 156 },
        ],
        edges: [
          { id: `draft:e1-${s}`, from: svcId, to: pgTblId, label: "SQL", protocol: "PostgreSQL" },
          { id: `draft:e2-${s}`, from: svcId, to: cacheId, label: "GET/SET", protocol: "Redis" },
        ],
      };
    },
  },
  {
    id: "transactional-outbox",
    name: "Transactional Outbox + Kafka",
    description: "Reliable event publishing from PostgreSQL Outbox to Kafka consumer",
    build: (x, y, s) => {
      const prodId = `draft:prod-${s}`;
      const pgContId = `draft:cont-pg-${s}`;
      const outboxId = `draft:outbox-${s}`;
      const kafkaContId = `draft:cont-kafka-${s}`;
      const topicId = `draft:topic-${s}`;
      const consId = `draft:cons-${s}`;
      return {
        containers: [
          { id: pgContId, name: "PostgreSQL", kind: "postgres", x: x + 312, y: y + 104, w: 224, h: 116 },
          { id: kafkaContId, name: "Kafka", kind: "kafka", x: x + 312, y: y - 76, w: 224, h: 116 },
        ],
        nodes: [
          { id: prodId, name: "Order Service", kind: "service", x, y: y + 144 },
          { id: outboxId, name: "outbox_events", kind: "table", containerId: pgContId, x: x + 342, y: y + 144 },
          { id: topicId, name: "orders.events", kind: "topic", containerId: kafkaContId, x: x + 342, y: y - 36 },
          { id: consId, name: "Billing Service", kind: "service", x: x + 684, y: y - 36 },
        ],
        edges: [
          { id: `draft:e1-${s}`, from: prodId, to: outboxId, label: "INSERT", protocol: "PostgreSQL", sync: true },
          { id: `draft:e2-${s}`, from: outboxId, to: topicId, label: "relay", protocol: "CDC", sync: false },
          { id: `draft:e3-${s}`, from: topicId, to: consId, label: "consume", protocol: "Kafka", sync: false },
        ],
      };
    },
  },
  {
    id: "api-gateway-bff",
    name: "API Gateway + BFF + 2 Services",
    description: "Edge gateway routing to backend-for-frontend and downstream APIs",
    build: (x, y, s) => {
      const gwId = `draft:gw-${s}`;
      const bffId = `draft:bff-${s}`;
      const s1Id = `draft:svc1-${s}`;
      const s2Id = `draft:svc2-${s}`;
      return {
        containers: [],
        nodes: [
          { id: gwId, name: "API Gateway", kind: "service", x, y: y + 64 },
          { id: bffId, name: "Web BFF", kind: "service", x: x + 304, y: y + 64 },
          { id: s1Id, name: "Users API", kind: "service", x: x + 608, y },
          { id: s2Id, name: "Catalog API", kind: "service", x: x + 608, y: y + 128 },
        ],
        edges: [
          { id: `draft:e1-${s}`, from: gwId, to: bffId, label: "HTTPS", protocol: "HTTP" },
          { id: `draft:e2-${s}`, from: bffId, to: s1Id, label: "gRPC", protocol: "gRPC" },
          { id: `draft:e3-${s}`, from: bffId, to: s2Id, label: "gRPC", protocol: "gRPC" },
        ],
      };
    },
  },
  {
    id: "event-driven-saga",
    name: "Event-Driven Saga",
    description: "Orchestrator coordinating 2 workers through Kafka command/reply topics",
    build: (x, y, s) => {
      const orchId = `draft:orch-${s}`;
      const kafkaContId = `draft:cont-kafka-${s}`;
      const cmdTopicId = `draft:cmd-${s}`;
      const w1Id = `draft:w1-${s}`;
      const w2Id = `draft:w2-${s}`;
      return {
        containers: [
          { id: kafkaContId, name: "Kafka", kind: "kafka", x: x + 312, y: y + 24, w: 224, h: 116 },
        ],
        nodes: [
          { id: orchId, name: "Checkout Saga", kind: "service", x, y: y + 64 },
          { id: cmdTopicId, name: "saga.commands", kind: "topic", containerId: kafkaContId, x: x + 342, y: y + 64 },
          { id: w1Id, name: "Inventory Worker", kind: "service", x: x + 684, y },
          { id: w2Id, name: "Payment Worker", kind: "service", x: x + 684, y: y + 128 },
        ],
        edges: [
          { id: `draft:e1-${s}`, from: orchId, to: cmdTopicId, label: "publish", protocol: "Kafka", sync: false },
          { id: `draft:e2-${s}`, from: cmdTopicId, to: w1Id, label: "consume", protocol: "Kafka", sync: false },
          { id: `draft:e3-${s}`, from: cmdTopicId, to: w2Id, label: "consume", protocol: "Kafka", sync: false },
        ],
      };
    },
  },
];

/**
 * Pure helper: snaps a coordinate to a clean grid (default 16px).
 */
export function snapToGrid(value: number, gridSize = 16): number {
  return Math.round(value / gridSize) * gridSize;
}

/**
 * Pure helper: computes a non-overlapping top-left insertion point for a new template
 * to the right of existing manual draft nodes and containers.
 */
export function findTemplateInsertOrigin(board: DraftOverlay): { x: number; y: number } {
  const nodes = board.addedNodes ?? [];
  const containers = board.addedContainers ?? [];
  if (nodes.length === 0 && containers.length === 0) {
    return { x: 80, y: 80 };
  }
  let maxX = -Infinity;
  let minY = Infinity;
  for (const n of nodes) {
    maxX = Math.max(maxX, n.x + 190);
    minY = Math.min(minY, n.y);
  }
  for (const c of containers) {
    maxX = Math.max(maxX, c.x + (c.w ?? 240));
    minY = Math.min(minY, c.y);
  }
  return {
    x: Math.round(maxX + 80),
    y: Math.round(Math.max(80, minY)),
  };
}

/**
 * Pure helper: cleanly arranges manual draft nodes & containers into layered columns
 * (Services left-to-right by edge depth, capped at 4 per column; Infrastructure containers/resources
 * to the right; Notes furthest right).
 */
export function autoLayoutDraftOverlay(draft: DraftOverlay): DraftOverlay {
  const containers = (draft.addedContainers ?? []).map((c) => ({ ...c }));
  const nodes = draft.addedNodes.map((n) => ({ ...n }));
  const notes = draft.notes.map((n) => ({ ...n }));

  const services = nodes.filter((n) => n.kind === "service" && !n.containerId);
  const looseResources = nodes.filter((n) => n.kind !== "service" && !n.containerId);

  const serviceIds = new Set(services.map((s) => s.id));
  const incoming = new Map<string, string[]>();
  const outgoing = new Map<string, string[]>();
  const inDegree = new Map<string, number>();
  for (const s of services) {
    incoming.set(s.id, []);
    outgoing.set(s.id, []);
    inDegree.set(s.id, 0);
  }
  for (const e of draft.addedEdges ?? []) {
    if (serviceIds.has(e.from) && serviceIds.has(e.to) && e.from !== e.to) {
      outgoing.get(e.from)!.push(e.to);
      incoming.get(e.to)!.push(e.from);
      inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
    }
  }

  // Deterministic topological depth (Kahn's algorithm; cycles fall back to depth 0 or max predecessor + 1)
  const depthById = new Map<string, number>();
  const queue: string[] = [];
  for (const s of services) {
    if ((inDegree.get(s.id) ?? 0) === 0) {
      depthById.set(s.id, 0);
      queue.push(s.id);
    }
  }
  while (queue.length > 0) {
    const id = queue.shift()!;
    const d = depthById.get(id) ?? 0;
    for (const nxt of outgoing.get(id) ?? []) {
      const nextDepth = Math.max(depthById.get(nxt) ?? 0, d + 1);
      depthById.set(nxt, nextDepth);
      const rem = (inDegree.get(nxt) ?? 1) - 1;
      inDegree.set(nxt, rem);
      if (rem === 0) queue.push(nxt);
    }
  }
  for (const s of services) {
    if (!depthById.has(s.id)) {
      let maxPred = -1;
      for (const p of incoming.get(s.id) ?? []) {
        if (depthById.has(p)) maxPred = Math.max(maxPred, depthById.get(p)!);
      }
      depthById.set(s.id, maxPred + 1);
    }
  }

  // Group services by depth and split any layer taller than MAX_PER_COL into adjacent columns
  const MAX_PER_COL = 4;
  const COL_GAP = 310;
  const ROW_GAP = 120;
  const START_X = 80;
  const START_Y = 80;

  const byDepth = new Map<number, typeof services>();
  for (const s of services) {
    const d = depthById.get(s.id) ?? 0;
    const list = byDepth.get(d) ?? [];
    list.push(s);
    byDepth.set(d, list);
  }

  const columns: Array<typeof services> = [];
  const sortedDepths = [...byDepth.keys()].sort((a, b) => a - b);
  for (const d of sortedDepths) {
    const group = byDepth.get(d)!;
    for (let i = 0; i < group.length; i += MAX_PER_COL) {
      columns.push(group.slice(i, i + MAX_PER_COL));
    }
  }

  columns.forEach((col, colIdx) => {
    col.forEach((s, rowIdx) => {
      s.x = START_X + colIdx * COL_GAP;
      s.y = START_Y + rowIdx * ROW_GAP;
    });
  });

  const containersX = columns.length > 0 ? START_X + columns.length * COL_GAP : START_X;
  let containerY = 64;
  let maxContainerRight = containersX;
  for (const c of containers) {
    const children = nodes.filter((n) => n.containerId === c.id);
    const cols = Math.max(1, Math.min(2, children.length));
    const rows = Math.max(1, Math.ceil(children.length / cols));
    c.x = containersX;
    c.y = containerY;
    c.w = Math.max(216, cols * 184 + 32);
    c.h = Math.max(112, 48 + rows * 76 + 16);
    children.forEach((child, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      child.x = c.x + 16 + col * 184;
      child.y = c.y + 44 + row * 76;
    });
    maxContainerRight = Math.max(maxContainerRight, c.x + c.w);
    containerY += c.h + 48;
  }

  looseResources.forEach((r, idx) => {
    r.x = containersX + 16;
    r.y = containerY + idx * 88;
  });

  const hasInfra = containers.length > 0 || looseResources.length > 0;
  const notesX = hasInfra ? Math.max(maxContainerRight, containersX + 200) + 64 : containersX;
  notes.forEach((note, idx) => {
    note.x = notesX;
    note.y = START_Y + idx * 84;
  });

  return {
    ...draft,
    addedContainers: containers,
    addedNodes: nodes,
    notes,
  };
}

/**
 * Pure helper: infers sensible default label, protocol, and sync/async semantics
 * when a user draws a new edge between two nodes/containers on a board.
 */
export function inferDraftEdgeMeta(
  fromId: string,
  toId: string,
  board: DraftOverlay,
  topology?: Topology
): { label: string; protocol: string; sync: boolean } {
  const resolveKind = (id: string): string | undefined => {
    const dn = board.addedNodes.find((n) => n.id === id);
    if (dn) return dn.kind;
    const dc = (board.addedContainers ?? []).find((c) => c.id === id);
    if (dc) return dc.kind;
    if (topology) {
      if (topology.services.some((s) => s.id === id)) return "service";
      for (const c of topology.containers) {
        if (c.id === id) return c.kind;
        const r = c.resources.find((res) => res.id === id);
        if (r) return r.kind;
      }
    }
    return undefined;
  };

  const fromKind = resolveKind(fromId);
  const toKind = resolveKind(toId);

  if (toKind === "postgres" || toKind === "table" || toKind === "database") {
    return { label: "SQL", protocol: "PostgreSQL", sync: true };
  }
  if (toKind === "mysql") {
    return { label: "SQL", protocol: "MySQL", sync: true };
  }
  if (toKind === "mongodb") {
    return { label: "Query", protocol: "MongoDB", sync: true };
  }
  if (toKind === "redis" || toKind === "cache") {
    return { label: "GET/SET", protocol: "Redis", sync: true };
  }
  if (toKind === "kafka" || toKind === "topic") {
    return { label: "publish", protocol: "Kafka", sync: false };
  }
  if (toKind === "rabbitmq" || toKind === "queue") {
    return { label: "publish", protocol: "AMQP", sync: false };
  }
  if (fromKind === "kafka" || fromKind === "topic") {
    return { label: "consume", protocol: "Kafka", sync: false };
  }
  if (fromKind === "rabbitmq" || fromKind === "queue") {
    return { label: "consume", protocol: "AMQP", sync: false };
  }
  return { label: "HTTP", protocol: "HTTP", sync: true };
}
