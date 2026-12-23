import assert from "node:assert/strict";
import test from "node:test";
import { getEdgeHealthStatus } from "./edgeHealth.ts";

test("marks declarative compose depends_on edge without telemetry as static", () => {
  const res = getEdgeHealthStatus({
    kind: "depends_on",
    source: "compose",
    count: 1,
  });
  assert.equal(res.status, "static");
  assert.equal(res.isLive, false);
});

test("marks compose edge with zero telemetry metrics as static", () => {
  const res = getEdgeHealthStatus({
    kind: "db",
    source: "compose",
    count: 1,
  });
  assert.equal(res.status, "static");
  assert.equal(res.isLive, false);
});

test("marks active OTLP edge within normal RED thresholds as healthy", () => {
  const res = getEdgeHealthStatus({
    kind: "queue",
    source: "otlp",
    count: 385,
    avgLatencyMs: 4.8,
    p95LatencyMs: 11.4,
    rps: 185,
    throughput: "185 msg/s",
  });
  assert.equal(res.status, "healthy");
  assert.equal(res.isLive, true);
  assert.match(res.reason, /Healthy/);
  assert.match(res.reason, /185 msg\/s/);
});

test("marks edge with >= 0.5% error rate as degraded", () => {
  const res = getEdgeHealthStatus({
    kind: "queue",
    source: "otlp",
    count: 385,
    avgLatencyMs: 6.2,
    p95LatencyMs: 16.5,
    errorCount: 2,
    errorRate: 0.52,
    rps: 185,
  });
  assert.equal(res.status, "degraded");
  assert.equal(res.isLive, true);
  assert.match(res.reason, /0\.52% errors/);
});

test("marks edge with p95 >= 250ms as degraded even without errors", () => {
  const res = getEdgeHealthStatus({
    kind: "db",
    source: "otlp",
    count: 100,
    avgLatencyMs: 120,
    p95LatencyMs: 320,
  });
  assert.equal(res.status, "degraded");
  assert.equal(res.isLive, true);
  assert.match(res.reason, /p95 320 ms/);
});

test("marks edge with >= 5% error rate as critical", () => {
  const res = getEdgeHealthStatus({
    kind: "http",
    source: "beyla",
    count: 200,
    errorCount: 14,
    errorRate: 7.0,
    p95LatencyMs: 180,
  });
  assert.equal(res.status, "critical");
  assert.equal(res.isLive, true);
  assert.match(res.reason, /7\.0% errors/);
});

test("marks edge with p95 >= 1000ms as critical", () => {
  const res = getEdgeHealthStatus({
    kind: "http",
    source: "otlp",
    count: 50,
    avgLatencyMs: 420,
    p95LatencyMs: 1240,
  });
  assert.equal(res.status, "critical");
  assert.equal(res.isLive, true);
  assert.match(res.reason, /p95 1240 ms/);
});
