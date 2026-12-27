import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { analyzeClientHeuristics } from "./clientHeuristics.ts";
import { computeBlastRadius } from "./blastRadius.ts";
import { filterTopologyByFocus } from "./focus.ts";
import { computeStyle2Layout } from "../layout/style2Layout.ts";
import type { Container, Edge, Resource, Service, Topology } from "./types.ts";

function buildMessyScaleTopology(): { topo: Topology; sharedTableA: string; targetServiceId: string } {
  const now = "2026-12-27T12:00:00Z";
  const domains = ["payments", "orders", "identity", "logistics", "analytics", "notifications"];
  const owners = ["team-payments", "team-orders", "team-identity", "team-logistics", "team-data", "team-notify"];

  const services: Service[] = [];
  for (let i = 0; i < 85; i += 1) {
    const dIdx = i % domains.length;
    services.push({
      id: `svc:service-${String(i).padStart(2, "0")}`,
      name: `service-${String(i).padStart(2, "0")}`,
      domain: domains[dIdx],
      owner: i % 6 === 0 ? "" : owners[dIdx],
      health: "Healthy",
      source: "otlp",
      hasSnapshot: false,
      lastSeen: now,
    });
  }

  const containers: Container[] = [];
  for (let db = 0; db < 8; db += 1) {
    const cid = `container:postgres:db-${db}:app`;
    const resources: Resource[] = [];
    for (let t = 0; t < 25; t += 1) {
      const name = t === 0 ? "users" : t === 1 ? "orders" : `tbl_${String(t).padStart(2, "0")}`;
      resources.push({
        id: `res:${cid}:${name}`,
        containerId: cid,
        name,
        kind: "table",
      });
    }
    containers.push({
      id: cid,
      name: `PostgreSQL (db-${db}/app)`,
      kind: "postgres",
      resources,
    });
  }

  const kafkaId = "container:kafka";
  const kafkaResources: Resource[] = [];
  for (let i = 0; i < 100; i += 1) {
    const name = `events.topic.${String(i).padStart(3, "0")}`;
    kafkaResources.push({
      id: `res:${kafkaId}:${name}`,
      containerId: kafkaId,
      name,
      kind: "topic",
    });
  }
  containers.push({ id: kafkaId, name: "Kafka", kind: "kafka", resources: kafkaResources });

  const redisId = "container:redis";
  const redisResources: Resource[] = [];
  for (let i = 0; i < 40; i += 1) {
    const name = `cache-p${String(i).padStart(2, "0")}:*`;
    redisResources.push({
      id: `res:${redisId}:${name}`,
      containerId: redisId,
      name,
      kind: "cache",
    });
  }
  containers.push({ id: redisId, name: "Redis", kind: "redis", resources: redisResources });

  const edgeMap = new Map<string, Edge>();
  const addEdge = (
    from: string,
    to: string,
    kind: Edge["kind"],
    direction: Edge["direction"],
    operations: string[]
  ) => {
    const id = `edge:${from}:${to}`;
    const prev = edgeMap.get(id);
    if (prev) {
      if (prev.direction !== direction) prev.direction = "both";
      prev.operations = [...(prev.operations ?? []), ...operations];
      return;
    }
    edgeMap.set(id, { id, from, to, kind, direction, operations, count: 10, source: "otlp" });
  };

  for (let i = 0; i < services.length; i += 1) {
    const svcId = services[i].id;
    const dbIdx = i % 8;
    const pgRes = containers[dbIdx].resources;
    const tIdx = 2 + (i % 23);
    addEdge(svcId, pgRes[tIdx].id, "db", "out", ["INSERT"]);
    if (i < 8) {
      addEdge(svcId, pgRes[0].id, "db", "out", ["UPDATE"]);
      addEdge(svcId, pgRes[1].id, "db", "out", ["UPDATE"]);
    }
  }

  const sharedTableA = containers[0].resources[5].id;
  addEdge(services[1].id, sharedTableA, "db", "out", ["UPDATE"]);
  addEdge(services[2].id, sharedTableA, "db", "out", ["INSERT"]);

  for (let i = 0; i < 100; i += 1) {
    addEdge(services[i % services.length].id, kafkaResources[i].id, "queue", "out", ["publish"]);
    if (i < 80) {
      addEdge(kafkaResources[i].id, services[(i + 17) % services.length].id, "queue", "out", ["consume"]);
    }
  }

  for (let i = 0; i < 40; i += 1) {
    addEdge(services[i].id, redisResources[i].id, "cache", "both", ["GET"]);
    addEdge(services[i + 40].id, redisResources[i].id, "cache", "both", ["GET"]);
  }

  for (let i = 0; i < 60; i += 1) {
    addEdge(services[i].id, services[(i + 1) % services.length].id, "http", "out", ["GET /v1/items"]);
  }

  return {
    topo: {
      schemaVersion: "1.0.0",
      services,
      containers,
      edges: Array.from(edgeMap.values()),
    },
    sharedTableA,
    targetServiceId: services[1].id,
  };
}

describe("messy scale stress test (85 services, 200 tables, 100 topics)", () => {
  it("runs heuristics, blast radius, and focused layout quickly without hairball output", () => {
    const { topo, sharedTableA, targetServiceId } = buildMessyScaleTopology();
    assert.equal(topo.services.length, 85);
    assert.ok(topo.edges.length >= 400, `expected >= 400 edges, got ${topo.edges.length}`);

    const tHeur = performance.now();
    const findings = analyzeClientHeuristics(topo);
    const heurMs = performance.now() - tHeur;
    assert.ok(heurMs < 500, `analyzeClientHeuristics took ${heurMs.toFixed(1)} ms (> 500 ms)`);

    assert.ok(findings.some((f) => f.id === `finding:shared_db_table:${sharedTableA}`));
    assert.equal(findings.filter((f) => f.kind === "orphan_resource").length, 20);
    assert.equal(findings.filter((f) => f.kind === "unowned_service").length, 1);

    const tBlast = performance.now();
    const blast = computeBlastRadius(topo, targetServiceId);
    const blastMs = performance.now() - tBlast;
    assert.ok(blastMs < 50, `computeBlastRadius took ${blastMs.toFixed(1)} ms (> 50 ms)`);
    assert.ok(blast.totalImpactedCount > 0);

    const tLayout = performance.now();
    const focused = filterTopologyByFocus(topo, {
      type: "service",
      id: targetServiceId,
      label: "service-01",
    });
    const layout = computeStyle2Layout(focused, {}, new Set());
    const layoutMs = performance.now() - tLayout;
    assert.ok(layoutMs < 300, `focused layout took ${layoutMs.toFixed(1)} ms (> 300 ms)`);
    assert.ok(focused.services.length < topo.services.length / 2, "expected focus mode to prune hairball");
    for (const rect of layout.nodeRects.values()) {
      assert.ok(Number.isFinite(rect.x) && Number.isFinite(rect.y), "expected finite layout coordinates");
    }
  });
});
