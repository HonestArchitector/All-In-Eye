import type { DraftContainer, DraftEdge, DraftNode, DraftOverlay, Topology } from "./types.ts";

export interface BoardTemplate {
  id: string;
  name: string;
  description: string;
  tags?: string[];
  build: (originX: number, originY: number, suffix: string) => {
    containers: DraftContainer[];
    nodes: DraftNode[];
    edges: DraftEdge[];
  };
}

export const FEATURED_STARTER_TEMPLATE_IDS = [
  "service-pg-redis",
  "high-load-web",
  "resilient-third-party",
  "outbox-cdc-resilient",
] as const;

export const BOARD_TEMPLATES: BoardTemplate[] = [
  {
    id: "service-pg-redis",
    name: "Microservice + PG + Redis",
    description: "Classic stateful API service with PostgreSQL table and Redis cache",
    tags: ["REST API", "PostgreSQL", "Redis Cache"],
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
    tags: ["Outbox Pattern", "PostgreSQL CDC", "Kafka Events"],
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
    tags: ["API Gateway", "BFF Layer", "gRPC Services"],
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
    tags: ["Saga Orchestrator", "Kafka Topics", "Async Workers"],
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
  {
    id: "high-load-web",
    name: "High-Load Web (CDN + LB + Read Replica)",
    description: "Edge CDN offload, load-balanced web tier, and PostgreSQL primary/replica replication",
    tags: ["CDN Offload", "Load Balancer", "Read Replica"],
    build: (x, y, s) => {
      const clientId = `draft:client-${s}`;
      const cdnId = `draft:cdn-${s}`;
      const lbId = `draft:lb-${s}`;
      const webApiId = `draft:web-api-${s}`;
      const pgPrimaryContId = `draft:cont-pg-primary-${s}`;
      const primaryDbId = `draft:primary-db-${s}`;
      const pgReplicaContId = `draft:cont-pg-replica-${s}`;
      const readReplicaId = `draft:read-replica-${s}`;
      return {
        containers: [
          { id: pgPrimaryContId, name: "PostgreSQL Primary", kind: "postgres", zone: "AZ-1", x: x + 1224, y: y - 44, w: 224, h: 116 },
          { id: pgReplicaContId, name: "PostgreSQL Replica", kind: "postgres", zone: "AZ-2", x: x + 1224, y: y + 116, w: 224, h: 116 },
        ],
        nodes: [
          { id: clientId, name: "Client", kind: "service", presetId: "client", x, y: y + 60 },
          {
            id: cdnId,
            name: "CDN",
            kind: "cache",
            presetId: "cdn",
            x: x + 304,
            y: y + 60,
            simProfile: { capacityRps: 15000, baseLatencyMs: 5, replicas: 3, cacheHitRate: 0.85 },
          },
          {
            id: lbId,
            name: "Load Balancer",
            kind: "service",
            presetId: "load-balancer",
            x: x + 608,
            y: y + 60,
            simProfile: { capacityRps: 8000, baseLatencyMs: 3, replicas: 2 },
          },
          {
            id: webApiId,
            name: "Web API",
            kind: "service",
            zone: "AZ-1",
            x: x + 912,
            y: y + 60,
            simProfile: { capacityRps: 800, baseLatencyMs: 18, replicas: 3 },
          },
          {
            id: primaryDbId,
            name: "primary_db",
            kind: "table",
            containerId: pgPrimaryContId,
            zone: "AZ-1",
            x: x + 1254,
            y: y - 4,
            simProfile: { capacityRps: 400, baseLatencyMs: 25, replicas: 1, role: "primary" },
          },
          {
            id: readReplicaId,
            name: "read_replica",
            kind: "table",
            containerId: pgReplicaContId,
            zone: "AZ-2",
            x: x + 1254,
            y: y + 156,
            simProfile: { capacityRps: 400, baseLatencyMs: 25, replicas: 2, role: "replica" },
          },
        ],
        edges: [
          { id: `draft:e1-${s}`, from: clientId, to: cdnId, kind: "http", label: "HTTPS", protocol: "HTTP" },
          { id: `draft:e2-${s}`, from: cdnId, to: lbId, kind: "http", label: "HTTPS", protocol: "HTTP" },
          { id: `draft:e3-${s}`, from: lbId, to: webApiId, kind: "http", label: "HTTP", protocol: "HTTP" },
          { id: `draft:e4-${s}`, from: webApiId, to: primaryDbId, kind: "db", label: "SQL", protocol: "PostgreSQL" },
          { id: `draft:e5-${s}`, from: primaryDbId, to: readReplicaId, kind: "replication", label: "WAL sync", protocol: "PostgreSQL", sync: false },
        ],
      };
    },
  },
  {
    id: "cqrs-search-olap",
    name: "CQRS + Search + OLAP Pipeline",
    description: "Command/query split with sharded write store, CDC stream, search index, and OLAP store",
    tags: ["CQRS Split", "CDC Pipeline", "Search & OLAP"],
    build: (x, y, s) => {
      const gwId = `draft:gw-${s}`;
      const writeApiId = `draft:write-api-${s}`;
      const readApiId = `draft:read-api-${s}`;
      const pgContId = `draft:cont-pg-${s}`;
      const ordersWriteId = `draft:orders-write-${s}`;
      const cdcId = `draft:cdc-${s}`;
      const olapId = `draft:olap-${s}`;
      const searchId = `draft:search-${s}`;
      return {
        containers: [
          { id: pgContId, name: "PostgreSQL", kind: "postgres", x: x + 616, y: y - 60, w: 224, h: 116 },
        ],
        nodes: [
          {
            id: gwId,
            name: "API Gateway",
            kind: "endpoint",
            presetId: "api-gateway",
            x,
            y: y + 60,
            simProfile: { capacityRps: 4000, baseLatencyMs: 8, replicas: 2 },
          },
          {
            id: writeApiId,
            name: "Write API",
            kind: "service",
            x: x + 304,
            y: y - 20,
            simProfile: { capacityRps: 600, baseLatencyMs: 20, replicas: 2 },
          },
          {
            id: readApiId,
            name: "Read API",
            kind: "service",
            x: x + 304,
            y: y + 140,
            simProfile: { capacityRps: 1200, baseLatencyMs: 15, replicas: 2 },
          },
          {
            id: ordersWriteId,
            name: "orders_write",
            kind: "table",
            containerId: pgContId,
            x: x + 646,
            y: y - 20,
            simProfile: { capacityRps: 500, baseLatencyMs: 25, replicas: 2, shards: 2, hotShardSkew: 0.35 },
          },
          {
            id: cdcId,
            name: "CDC Pipeline",
            kind: "topic",
            presetId: "cdc-pipeline",
            x: x + 950,
            y: y - 20,
            simProfile: { capacityRps: 3000, baseLatencyMs: 12, replicas: 2 },
          },
          {
            id: olapId,
            name: "OLAP Store",
            kind: "database",
            presetId: "olap-store",
            x: x + 1254,
            y: y - 20,
            simProfile: { capacityRps: 800, baseLatencyMs: 60, replicas: 2, shards: 2 },
          },
          {
            id: searchId,
            name: "Search Index",
            kind: "database",
            presetId: "search-index",
            x: x + 1254,
            y: y + 140,
            simProfile: { capacityRps: 1200, baseLatencyMs: 25, replicas: 2, shards: 3 },
          },
        ],
        edges: [
          { id: `draft:e1-${s}`, from: gwId, to: writeApiId, kind: "http", label: "HTTPS", protocol: "HTTP" },
          { id: `draft:e2-${s}`, from: gwId, to: readApiId, kind: "http", label: "HTTPS", protocol: "HTTP" },
          { id: `draft:e3-${s}`, from: writeApiId, to: ordersWriteId, kind: "db", label: "INSERT", protocol: "PostgreSQL" },
          { id: `draft:e4-${s}`, from: ordersWriteId, to: cdcId, kind: "queue", label: "CDC", protocol: "CDC", sync: false },
          { id: `draft:e5-${s}`, from: cdcId, to: olapId, kind: "queue", label: "ingest", protocol: "Kafka", sync: false },
          { id: `draft:e6-${s}`, from: cdcId, to: searchId, kind: "queue", label: "index", protocol: "Kafka", sync: false },
          { id: `draft:e7-${s}`, from: readApiId, to: searchId, kind: "db", label: "query", protocol: "Elasticsearch" },
        ],
      };
    },
  },
  {
    id: "multi-az-failover",
    name: "Multi-AZ Active-Active Failover",
    description: "Dual-AZ active-active API and PostgreSQL replication eliminating SPOF and single-AZ risk",
    tags: ["Multi-AZ", "Active-Active", "Async Replication"],
    build: (x, y, s) => {
      const lbId = `draft:lb-${s}`;
      const apiAz1Id = `draft:api-az1-${s}`;
      const apiAz2Id = `draft:api-az2-${s}`;
      const pgAz1ContId = `draft:cont-pg-az1-${s}`;
      const dbAz1Id = `draft:db-az1-${s}`;
      const pgAz2ContId = `draft:cont-pg-az2-${s}`;
      const dbAz2Id = `draft:db-az2-${s}`;
      return {
        containers: [
          { id: pgAz1ContId, name: "PostgreSQL (AZ-1)", kind: "postgres", zone: "AZ-1", x: x + 616, y: y - 40, w: 224, h: 116 },
          { id: pgAz2ContId, name: "PostgreSQL (AZ-2)", kind: "postgres", zone: "AZ-2", x: x + 616, y: y + 120, w: 224, h: 116 },
        ],
        nodes: [
          {
            id: lbId,
            name: "Load Balancer",
            kind: "service",
            presetId: "load-balancer",
            x,
            y: y + 64,
            simProfile: { capacityRps: 8000, baseLatencyMs: 3, replicas: 2 },
          },
          {
            id: apiAz1Id,
            name: "API (AZ-1)",
            kind: "service",
            zone: "AZ-1",
            x: x + 304,
            y,
            simProfile: { capacityRps: 800, baseLatencyMs: 18, replicas: 2 },
          },
          {
            id: apiAz2Id,
            name: "API (AZ-2)",
            kind: "service",
            zone: "AZ-2",
            x: x + 304,
            y: y + 160,
            simProfile: { capacityRps: 800, baseLatencyMs: 18, replicas: 2 },
          },
          {
            id: dbAz1Id,
            name: "db_az1",
            kind: "table",
            containerId: pgAz1ContId,
            zone: "AZ-1",
            x: x + 646,
            y,
            simProfile: { capacityRps: 600, baseLatencyMs: 20, replicas: 2, role: "primary" },
          },
          {
            id: dbAz2Id,
            name: "db_az2",
            kind: "table",
            containerId: pgAz2ContId,
            zone: "AZ-2",
            x: x + 646,
            y: y + 160,
            simProfile: { capacityRps: 600, baseLatencyMs: 20, replicas: 2, role: "replica" },
          },
        ],
        edges: [
          { id: `draft:e1-${s}`, from: lbId, to: apiAz1Id, kind: "http", label: "HTTP", protocol: "HTTP" },
          { id: `draft:e2-${s}`, from: lbId, to: apiAz2Id, kind: "http", label: "HTTP", protocol: "HTTP" },
          { id: `draft:e3-${s}`, from: apiAz1Id, to: dbAz1Id, kind: "db", label: "SQL", protocol: "PostgreSQL" },
          { id: `draft:e4-${s}`, from: apiAz2Id, to: dbAz1Id, kind: "db", label: "SQL", protocol: "PostgreSQL" },
          { id: `draft:e5-${s}`, from: apiAz2Id, to: dbAz2Id, kind: "db", label: "SQL", protocol: "PostgreSQL" },
          { id: `draft:e6-${s}`, from: dbAz1Id, to: dbAz2Id, kind: "replication", label: "async repl", protocol: "PostgreSQL", sync: false },
        ],
      };
    },
  },
  {
    id: "resilient-third-party",
    name: "Resilient 3rd-Party (RateLimit + CB + DLQ)",
    description: "Gateway rate limiting, descending timeouts, circuit breaker with degraded fallback, bulkhead, and DLQ",
    tags: ["Circuit Breaker", "Rate Limit", "DLQ Fallback"],
    build: (x, y, s) => {
      const clientId = `draft:client-${s}`;
      const gwId = `draft:gw-${s}`;
      const paySvcId = `draft:pay-svc-${s}`;
      const extApiId = `draft:ext-api-${s}`;
      const dlqId = `draft:dlq-${s}`;
      return {
        containers: [],
        nodes: [
          { id: clientId, name: "Client", kind: "service", presetId: "client", x, y: y + 64 },
          {
            id: gwId,
            name: "API Gateway",
            kind: "endpoint",
            presetId: "api-gateway",
            x: x + 304,
            y: y + 64,
            simProfile: { capacityRps: 4000, baseLatencyMs: 8, replicas: 2 },
          },
          {
            id: paySvcId,
            name: "Payment Service",
            kind: "service",
            x: x + 608,
            y: y + 64,
            simProfile: { capacityRps: 1000, baseLatencyMs: 18, replicas: 2 },
          },
          {
            id: extApiId,
            name: "External Payment API",
            kind: "endpoint",
            presetId: "external-api",
            x: x + 912,
            y,
            simProfile: { capacityRps: 350, baseLatencyMs: 90, replicas: 2 },
          },
          {
            id: dlqId,
            name: "Payment DLQ",
            kind: "queue",
            presetId: "dlq",
            x: x + 912,
            y: y + 144,
            simProfile: { capacityRps: 2000, baseLatencyMs: 10, replicas: 1 },
          },
        ],
        edges: [
          {
            id: `draft:e1-${s}`,
            from: clientId,
            to: gwId,
            kind: "http",
            label: "HTTPS",
            protocol: "HTTP",
            sync: true,
            timeoutMs: 2200,
            resilience: { rateLimit: { enabled: true, maxRps: 1200 } },
          },
          {
            id: `draft:e2-${s}`,
            from: gwId,
            to: paySvcId,
            kind: "http",
            label: "gRPC",
            protocol: "gRPC",
            sync: true,
            timeoutMs: 900,
            resilience: {
              bulkhead: { enabled: true, maxConcurrent: 80 },
              retry: { maxAttempts: 1, budgetFraction: 0.2 },
            },
          },
          {
            id: `draft:e3-${s}`,
            from: paySvcId,
            to: extApiId,
            kind: "http",
            label: "HTTPS",
            protocol: "HTTP",
            sync: true,
            timeoutMs: 250,
            resilience: {
              circuitBreaker: { enabled: true, errorThresholdPercent: 25, fallback: "degraded_ok" },
              rateLimit: { enabled: true, maxRps: 300 },
              retry: { maxAttempts: 2, budgetFraction: 0.2 },
              bulkhead: { enabled: true, maxConcurrent: 40 },
            },
          },
          {
            id: `draft:e4-${s}`,
            from: paySvcId,
            to: dlqId,
            kind: "queue",
            label: "fallback",
            protocol: "AMQP",
            sync: false,
          },
        ],
      };
    },
  },
  {
    id: "outbox-cdc-resilient",
    name: "Transactional Outbox + CDC (Zero Dual-Write)",
    description: "Single-DB transactional outbox with CDC relay to Kafka and bounded consumer resilience",
    tags: ["Zero Dual-Write", "CDC Relay", "Bounded Retries"],
    build: (x, y, s) => {
      const orderSvcId = `draft:order-svc-${s}`;
      const pgContId = `draft:cont-pg-${s}`;
      const ordersTblId = `draft:orders-tbl-${s}`;
      const outboxTblId = `draft:outbox-tbl-${s}`;
      const relayId = `draft:relay-${s}`;
      const kafkaContId = `draft:cont-kafka-${s}`;
      const topicId = `draft:topic-${s}`;
      const billingId = `draft:billing-${s}`;
      return {
        containers: [
          {
            id: pgContId,
            name: "PostgreSQL",
            kind: "postgres",
            x: x + 312,
            y: y - 44,
            w: 224,
            h: 196,
            simProfile: { capacityRps: 900, baseLatencyMs: 20, replicas: 2 },
          },
          {
            id: kafkaContId,
            name: "Kafka",
            kind: "kafka",
            x: x + 968,
            y: y + 44,
            w: 224,
            h: 116,
            simProfile: { capacityRps: 3000, baseLatencyMs: 8, replicas: 2 },
          },
        ],
        nodes: [
          {
            id: orderSvcId,
            name: "Order Service",
            kind: "service",
            x,
            y: y + 36,
            simProfile: { capacityRps: 1000, baseLatencyMs: 15, replicas: 2 },
          },
          {
            id: ordersTblId,
            name: "orders",
            kind: "table",
            containerId: pgContId,
            x: x + 342,
            y: y - 4,
            simProfile: { capacityRps: 700, baseLatencyMs: 20, replicas: 2 },
          },
          {
            id: outboxTblId,
            name: "outbox_events",
            kind: "table",
            containerId: pgContId,
            x: x + 342,
            y: y + 84,
            simProfile: { capacityRps: 700, baseLatencyMs: 18, replicas: 2 },
          },
          {
            id: relayId,
            name: "Outbox Relay (CDC)",
            kind: "service",
            presetId: "worker",
            x: x + 656,
            y: y + 84,
            simProfile: { capacityRps: 1000, baseLatencyMs: 12, replicas: 2 },
          },
          {
            id: topicId,
            name: "orders.events",
            kind: "topic",
            containerId: kafkaContId,
            x: x + 998,
            y: y + 84,
            simProfile: { capacityRps: 3000, baseLatencyMs: 8, replicas: 2 },
          },
          {
            id: billingId,
            name: "Billing Worker",
            kind: "service",
            presetId: "worker",
            x: x + 1312,
            y: y + 84,
            simProfile: { capacityRps: 600, baseLatencyMs: 25, replicas: 2 },
          },
        ],
        edges: [
          {
            id: `draft:e1-${s}`,
            from: orderSvcId,
            to: ordersTblId,
            kind: "db",
            label: "INSERT",
            protocol: "PostgreSQL",
            sync: true,
            timeoutMs: 400,
            resilience: {
              bulkhead: { enabled: true, maxConcurrent: 60 },
              retry: { maxAttempts: 0 },
            },
          },
          {
            id: `draft:e2-${s}`,
            from: orderSvcId,
            to: outboxTblId,
            kind: "db",
            label: "INSERT",
            protocol: "PostgreSQL",
            sync: true,
            timeoutMs: 400,
            resilience: {
              retry: { maxAttempts: 0 },
            },
          },
          {
            id: `draft:e3-${s}`,
            from: outboxTblId,
            to: relayId,
            kind: "db",
            label: "SELECT",
            protocol: "CDC",
            direction: "out",
            sync: false,
          },
          {
            id: `draft:e4-${s}`,
            from: relayId,
            to: topicId,
            kind: "queue",
            label: "publish",
            protocol: "Kafka",
            sync: false,
            resilience: {
              retry: { maxAttempts: 2, budgetFraction: 0.2 },
            },
          },
          {
            id: `draft:e5-${s}`,
            from: topicId,
            to: billingId,
            kind: "queue",
            label: "consume",
            protocol: "Kafka",
            sync: false,
            resilience: {
              rateLimit: { enabled: true, maxRps: 500 },
              bulkhead: { enabled: true, maxConcurrent: 50 },
            },
          },
        ],
      };
    },
  },
];

export function getFeaturedStarterTemplates(): BoardTemplate[] {
  const byId = new Map(BOARD_TEMPLATES.map((tpl) => [tpl.id, tpl]));
  return FEATURED_STARTER_TEMPLATE_IDS.map((id) => byId.get(id)).filter(
    (tpl): tpl is BoardTemplate => tpl !== undefined
  );
}

/**
 * Pure deterministic helper: creates a new blank-mode DraftOverlay initialized
 * with the specified starter template's containers, nodes, and edges.
 */
export function buildBoardFromTemplate(
  templateId: string,
  options: { boardId: string; suffix: string; name?: string; originX?: number; originY?: number }
): DraftOverlay | null {
  const tpl = BOARD_TEMPLATES.find((t) => t.id === templateId);
  if (!tpl) return null;
  const built = tpl.build(options.originX ?? 140, options.originY ?? 140, options.suffix);
  return {
    id: options.boardId,
    name: options.name ?? tpl.name,
    mode: "blank",
    removedEdges: [],
    addedContainers: built.containers,
    addedNodes: built.nodes,
    addedEdges: built.edges,
    notes: [],
    positions: {},
  };
}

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

  const dbKinds = new Set(["postgres", "mysql", "mongodb", "table", "database"]);
  if (fromKind && toKind && dbKinds.has(fromKind) && dbKinds.has(toKind)) {
    return { label: "replication", protocol: "Replication", sync: false };
  }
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
