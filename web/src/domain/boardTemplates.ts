import type { DraftContainer, DraftEdge, DraftNode, DraftOverlay } from "./types.ts";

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
          { id: pgContId, name: "PostgreSQL", kind: "postgres", x: x + 240, y: y - 32, w: 210, h: 112 },
          { id: redisContId, name: "Redis", kind: "redis", x: x + 240, y: y + 104, w: 210, h: 112 },
        ],
        nodes: [
          { id: svcId, name: "Order Service", kind: "service", x, y: y + 56 },
          { id: pgTblId, name: "orders", kind: "table", containerId: pgContId, x: x + 262, y: y + 8 },
          { id: cacheId, name: "order:session", kind: "cache", containerId: redisContId, x: x + 262, y: y + 144 },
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
          { id: pgContId, name: "PostgreSQL", kind: "postgres", x: x + 230, y: y + 84, w: 214, h: 112 },
          { id: kafkaContId, name: "Kafka", kind: "kafka", x: x + 230, y: y - 56, w: 214, h: 112 },
        ],
        nodes: [
          { id: prodId, name: "Order Service", kind: "service", x, y: y + 124 },
          { id: outboxId, name: "outbox_events", kind: "table", containerId: pgContId, x: x + 254, y: y + 124 },
          { id: topicId, name: "orders.events", kind: "topic", containerId: kafkaContId, x: x + 254, y: y - 16 },
          { id: consId, name: "Billing Service", kind: "service", x: x + 496, y: y - 16 },
        ],
        edges: [
          { id: `draft:e1-${s}`, from: prodId, to: outboxId, label: "INSERT", protocol: "PostgreSQL" },
          { id: `draft:e2-${s}`, from: outboxId, to: topicId, label: "relay", protocol: "CDC" },
          { id: `draft:e3-${s}`, from: topicId, to: consId, label: "consume", protocol: "Kafka" },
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
          { id: gwId, name: "API Gateway", kind: "service", x, y: y + 52 },
          { id: bffId, name: "Web BFF", kind: "service", x: x + 224, y: y + 52 },
          { id: s1Id, name: "Users API", kind: "service", x: x + 448, y },
          { id: s2Id, name: "Catalog API", kind: "service", x: x + 448, y: y + 104 },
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
          { id: kafkaContId, name: "Kafka", kind: "kafka", x: x + 228, y: y + 16, w: 212, h: 112 },
        ],
        nodes: [
          { id: orchId, name: "Checkout Saga", kind: "service", x, y: y + 56 },
          { id: cmdTopicId, name: "saga.commands", kind: "topic", containerId: kafkaContId, x: x + 252, y: y + 56 },
          { id: w1Id, name: "Inventory Worker", kind: "service", x: x + 492, y },
          { id: w2Id, name: "Payment Worker", kind: "service", x: x + 492, y: y + 112 },
        ],
        edges: [
          { id: `draft:e1-${s}`, from: orchId, to: cmdTopicId, label: "publish", protocol: "Kafka" },
          { id: `draft:e2-${s}`, from: cmdTopicId, to: w1Id, label: "consume", protocol: "Kafka" },
          { id: `draft:e3-${s}`, from: cmdTopicId, to: w2Id, label: "consume", protocol: "Kafka" },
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
 * Pure helper: cleanly arranges manual draft nodes & containers into aligned columns
 * (Services left, Infrastructure containers/resources center, Notes right).
 */
export function autoLayoutDraftOverlay(draft: DraftOverlay): DraftOverlay {
  const containers = (draft.addedContainers ?? []).map((c) => ({ ...c }));
  const nodes = draft.addedNodes.map((n) => ({ ...n }));
  const notes = draft.notes.map((n) => ({ ...n }));

  const services = nodes.filter((n) => n.kind === "service" && !n.containerId);
  const looseResources = nodes.filter((n) => n.kind !== "service" && !n.containerId);

  services.forEach((s, idx) => {
    s.x = 80;
    s.y = 80 + idx * 96;
  });

  let containerY = 64;
  for (const c of containers) {
    const children = nodes.filter((n) => n.containerId === c.id);
    const cols = Math.max(1, Math.min(2, children.length));
    const rows = Math.max(1, Math.ceil(children.length / cols));
    c.x = 336;
    c.y = containerY;
    c.w = Math.max(216, cols * 184 + 32);
    c.h = Math.max(112, 48 + rows * 76 + 16);
    children.forEach((child, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      child.x = c.x + 16 + col * 184;
      child.y = c.y + 44 + row * 76;
    });
    containerY += c.h + 32;
  }

  looseResources.forEach((r, idx) => {
    r.x = 352;
    r.y = containerY + idx * 88;
  });

  const notesX = containers.length > 0 ? 640 : 352;
  notes.forEach((note, idx) => {
    note.x = notesX;
    note.y = 80 + idx * 84;
  });

  return {
    ...draft,
    addedContainers: containers,
    addedNodes: nodes,
    notes,
  };
}
