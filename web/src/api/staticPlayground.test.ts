import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  createStaticPlaygroundHandler,
  isStaticPlaygroundMode,
  resolvePlaygroundDataUrl,
  type StaticPlaygroundIndex,
  type StaticPlaygroundWorkspaceBundle,
} from "./staticPlayground.ts";

class TestApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const createError = (msg: string, status: number, code?: string) =>
  new TestApiError(msg, status, code);

function makeFixtureIndex(): StaticPlaygroundIndex {
  return {
    authStatus: {
      authEnabled: false,
      localAuthEnabled: false,
      setupRequired: false,
      playground: true,
    },
    authMe: {
      authEnabled: false,
      playground: true,
      subject: "playground-viewer",
      role: "viewer",
      authMethod: "playground",
    },
    workspaces: [
      { id: "default", name: "Default", createdAt: "2026-01-01T00:00:00Z" },
      { id: "fintech-k8s", name: "FinTech K8s", createdAt: "2026-01-01T00:00:00Z" },
    ],
    defaultWorkspace: "fintech-k8s",
  };
}

function makeFixtureWorkspace(): StaticPlaygroundWorkspaceBundle {
  return {
    topology: {
      schemaVersion: "1.0.0",
      services: [
        {
          id: "svc:gateway",
          name: "api-gateway",
          source: "otlp",
          hasSnapshot: true,
          lastSeen: "2026-01-01T00:00:00Z",
        },
        {
          id: "svc:ledger",
          name: "ledger-service",
          source: "otlp",
          hasSnapshot: false,
          lastSeen: "2026-01-01T00:00:00Z",
        },
      ],
      containers: [],
      edges: [],
    },
    layout: { "svc:gateway": { x: 100, y: 200 } },
    heuristics: [],
    bindings: [],
    drafts: [
      {
        id: "draft-1",
        name: "Q1 Plan",
        removedEdges: [],
        addedNodes: [],
        addedEdges: [],
        notes: [],
      },
    ],
    draftVersions: {
      "draft-1": [
        {
          id: "ver-1",
          draftId: "draft-1",
          version: 1,
          status: "draft",
          snapshot: {
            id: "draft-1",
            name: "Q1 Plan",
            removedEdges: [],
            addedNodes: [],
            addedEdges: [],
            notes: [],
          },
          createdAt: "2026-01-01T00:00:00Z",
        },
      ],
    },
    flows: [],
    snapshots: [
      {
        id: "snap-1",
        label: "Baseline",
        createdAt: "2026-01-01T00:00:00Z",
        servicesCount: 2,
        containersCount: 0,
        resourcesCount: 0,
        edgesCount: 0,
      },
    ],
    diffs: {
      "snap-1|live": {
        from: { id: "snap-1", label: "Baseline" },
        to: { id: "live", label: "Live" },
        summary: {
          addedServices: 1,
          removedServices: 0,
          addedContainers: 0,
          removedContainers: 0,
          addedResources: 0,
          removedResources: 0,
          addedEdges: 0,
          removedEdges: 0,
        },
        addedServices: [],
        removedServices: [],
        addedContainers: [],
        removedContainers: [],
        addedResources: [],
        removedResources: [],
        addedEdges: [],
        removedEdges: [],
        base: { schemaVersion: "1.0.0", services: [], containers: [], edges: [] },
        target: { schemaVersion: "1.0.0", services: [], containers: [], edges: [] },
      },
    },
    changeFeed: {
      workspaceId: "fintech-k8s",
      latestSnapshotId: "snap-1",
      entries: Array.from({ length: 25 }, (_, i) => ({
        id: `entry-${i}`,
        kind: "live_drift" as const,
        from: { id: "snap-1", label: "Baseline" },
        to: { id: "live", label: "Live" },
        timestamp: "2026-01-01T00:00:00Z",
        hasChanges: true,
        structural: {
          addedServices: 0,
          removedServices: 0,
          addedContainers: 0,
          removedContainers: 0,
          addedResources: 0,
          removedResources: 0,
          addedEdges: 0,
          removedEdges: 0,
        },
        heuristics: {
          addedCount: 0,
          resolvedCount: 0,
          addedByKind: {},
          resolvedByKind: {},
        },
        summaryText: `Change ${i}`,
        diffPath: "/?diff=snap-1",
      })),
    },
    digestPreviews: {
      "": {
        workspaceId: "fintech-k8s",
        workspaceName: "FinTech K8s",
        generatedAt: "2026-01-01T00:00:00Z",
        hasBaseline: true,
        from: { id: "snap-1", label: "Baseline" },
        to: { id: "live", label: "Live" },
        hasChanges: true,
        structural: {
          addedServices: 0,
          removedServices: 0,
          addedContainers: 0,
          removedContainers: 0,
          addedResources: 0,
          removedResources: 0,
          addedEdges: 0,
          removedEdges: 0,
        },
        heuristics: {
          addedCount: 0,
          resolvedCount: 0,
          addedByKind: {},
          resolvedByKind: {},
        },
        newFindings: [],
        resolvedFindings: [],
        title: "Weekly Digest",
        summary: "No critical drift",
        webhookCount: 0,
      },
      "snap-1|live": {
        workspaceId: "fintech-k8s",
        workspaceName: "FinTech K8s",
        generatedAt: "2026-01-01T00:00:00Z",
        hasBaseline: true,
        from: { id: "snap-1", label: "Baseline" },
        to: { id: "live", label: "Live" },
        hasChanges: true,
        structural: {
          addedServices: 1,
          removedServices: 0,
          addedContainers: 0,
          removedContainers: 0,
          addedResources: 0,
          removedResources: 0,
          addedEdges: 0,
          removedEdges: 0,
        },
        heuristics: {
          addedCount: 0,
          resolvedCount: 0,
          addedByKind: {},
          resolvedByKind: {},
        },
        newFindings: [],
        resolvedFindings: [],
        title: "Snapshot Digest",
        summary: "1 service added",
        webhookCount: 0,
      },
    },
    serviceSnapshots: {
      "svc:gateway": {
        serviceId: "svc:gateway",
        version: "1.2.3",
        language: "go",
        updatedAt: "2026-01-01T00:00:00Z",
        facts: { modules: [], edges: [] },
      },
    },
    telemetry: {
      summary: {
        totalTraces: 3,
        totalLogs: 3,
        totalErrorGroups: 2,
        errorCountByService: { "svc:ledger": 2 },
      },
      traces: [
        {
          traceId: "tr-1",
          rootServiceId: "svc:gateway",
          rootService: "api-gateway",
          rootOperation: "POST /payments",
          startTime: "2026-01-01T00:00:00Z",
          durationMs: 320,
          spanCount: 2,
          hasError: true,
          services: ["api-gateway", "ledger-service"],
        },
        {
          traceId: "tr-2",
          rootServiceId: "svc:gateway",
          rootService: "api-gateway",
          rootOperation: "GET /health",
          startTime: "2026-01-01T00:01:00Z",
          durationMs: 12,
          spanCount: 1,
          hasError: false,
          services: ["api-gateway"],
        },
        {
          traceId: "tr-3",
          rootServiceId: "svc:ledger",
          rootService: "ledger-service",
          rootOperation: "POST /settle",
          startTime: "2026-01-01T00:02:00Z",
          durationMs: 250,
          spanCount: 1,
          hasError: false,
          services: ["ledger-service"],
        },
      ],
      traceDetails: {
        "tr-1": {
          summary: {
            traceId: "tr-1",
            rootServiceId: "svc:gateway",
            rootService: "api-gateway",
            rootOperation: "POST /payments",
            startTime: "2026-01-01T00:00:00Z",
            durationMs: 320,
            spanCount: 2,
            hasError: true,
            services: ["api-gateway", "ledger-service"],
          },
          spans: [
            {
              traceId: "tr-1",
              spanId: "sp-1",
              serviceId: "svc:gateway",
              serviceName: "api-gateway",
              targetNodeId: "svc:ledger",
              operation: "POST /payments",
              kind: "server",
              startTime: "2026-01-01T00:00:00Z",
              durationMs: 320,
              status: "error",
              errorMessage: "timeout",
            },
            {
              traceId: "tr-1",
              spanId: "sp-2",
              parentSpanId: "sp-1",
              serviceId: "svc:ledger",
              serviceName: "ledger-service",
              operation: "INSERT ledger",
              kind: "client",
              startTime: "2026-01-01T00:00:00Z",
              durationMs: 210,
              status: "error",
            },
          ],
          nodeIds: ["svc:gateway", "svc:ledger"],
        },
      },
      logs: [
        {
          id: "log-1",
          timestamp: "2026-01-01T00:00:00Z",
          serviceId: "svc:ledger",
          service: "ledger-service",
          severity: "ERROR",
          body: "Connection timeout to postgres",
          traceId: "tr-1",
        },
        {
          id: "log-2",
          timestamp: "2026-01-01T00:00:01Z",
          serviceId: "svc:gateway",
          service: "api-gateway",
          severity: "WARN",
          body: "Retrying ledger call",
          traceId: "tr-1",
        },
        {
          id: "log-3",
          timestamp: "2026-01-01T00:01:00Z",
          serviceId: "svc:gateway",
          service: "api-gateway",
          severity: "INFO",
          body: "Health check ok",
          traceId: "tr-2",
        },
      ],
      errors: [
        {
          id: "err-1",
          serviceId: "svc:ledger",
          serviceName: "ledger-service",
          signature: "ledger: timeout",
          message: "timeout",
          count: 5,
          firstSeen: "2026-01-01T00:00:00Z",
          lastSeen: "2026-01-01T00:02:00Z",
          sampleTraceId: "tr-1",
        },
        {
          id: "err-2",
          serviceId: "svc:gateway",
          serviceName: "api-gateway",
          signature: "gateway: 502",
          message: "bad gateway",
          count: 2,
          firstSeen: "2026-01-01T00:00:00Z",
          lastSeen: "2026-01-01T00:01:00Z",
        },
      ],
      metricsAll: {
        serviceId: "",
        buckets: [],
        operations: [
          {
            operation: "POST /payments",
            kind: "server",
            requests: 10,
            errors: 2,
            errorRate: 20,
            avgMs: 120,
            p95Ms: 320,
          },
        ],
      },
      metricsByService: {
        "svc:ledger": {
          serviceId: "svc:ledger",
          buckets: [],
          operations: [
            {
              operation: "INSERT ledger",
              kind: "client",
              requests: 5,
              errors: 1,
              errorRate: 20,
              avgMs: 150,
              p95Ms: 210,
            },
          ],
        },
      },
    },
  };
}

function makeMockFetcher(files: Record<string, unknown>) {
  const calls: string[] = [];
  const fetcher = async (url: string): Promise<Response> => {
    calls.push(url);
    if (!(url in files)) {
      return new Response(JSON.stringify({ error: "missing" }), { status: 404 });
    }
    return new Response(JSON.stringify(files[url]), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  return { fetcher, calls };
}

describe("staticPlayground adapter", () => {
  it("returns false for isStaticPlaygroundMode when Vite define is absent", () => {
    assert.equal(isStaticPlaygroundMode(), false);
  });

  it("resolves playground-data URLs under subpaths and index.html", () => {
    assert.equal(
      resolvePlaygroundDataUrl(
        "index.json",
        "https://example.com/All-In-Eye/?workspace=fintech-k8s"
      ),
      "https://example.com/All-In-Eye/playground-data/index.json"
    );
    assert.equal(
      resolvePlaygroundDataUrl(
        "workspaces/fintech-k8s.json",
        "https://example.com/All-In-Eye/index.html#section"
      ),
      "https://example.com/All-In-Eye/playground-data/workspaces/fintech-k8s.json"
    );
    assert.equal(
      resolvePlaygroundDataUrl("index.json", "https://example.com/"),
      "https://example.com/playground-data/index.json"
    );
  });

  it("serves empty bootstrap data for default workspace without fetching workspace bundle", async () => {
    const baseUrl = "https://example.com/All-In-Eye/?workspace=default";
    const { fetcher, calls } = makeMockFetcher({
      "https://example.com/All-In-Eye/playground-data/index.json": makeFixtureIndex(),
    });
    const handle = createStaticPlaygroundHandler(fetcher, { baseUrl });

    const topology = await handle<{ services: unknown[]; containers: unknown[]; edges: unknown[] }>(
      "/api/topology",
      undefined,
      "default",
      createError
    );
    assert.deepEqual(topology.services, []);
    assert.deepEqual(await handle("/api/heuristics", undefined, "default", createError), []);
    assert.deepEqual(await handle("/api/layout", undefined, "default", createError), {});
    assert.deepEqual(await handle("/api/flows", undefined, "default", createError), { flows: [] });
    assert.deepEqual(await handle("/api/snapshots", undefined, "default", createError), {
      snapshots: [],
    });
    assert.deepEqual(await handle("/api/drift/feed", undefined, "default", createError), {
      workspaceId: "default",
      entries: [],
    });
    assert.deepEqual(await handle("/api/telemetry/summary", undefined, "default", createError), {
      totalTraces: 0,
      totalLogs: 0,
      totalErrorGroups: 0,
      errorCountByService: {},
    });
    assert.deepEqual(await handle("/api/telemetry/metrics?service=svc:a", undefined, "default", createError), {
      serviceId: "svc:a",
      buckets: [],
      operations: [],
    });
    assert.equal(calls.length, 0);

    await assert.rejects(
      () => handle("/api/diff?from=snap-1", undefined, "default", createError),
      (err: TestApiError) => err.status === 404
    );
  });

  it("rejects mutation methods and blocked endpoints with 403", async () => {
    const baseUrl = "https://example.com/";
    const { fetcher } = makeMockFetcher({
      "https://example.com/playground-data/index.json": makeFixtureIndex(),
    });
    const handle = createStaticPlaygroundHandler(fetcher, { baseUrl });

    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      await assert.rejects(
        () => handle("/api/drafts", { method }, "fintech-k8s", createError),
        (err: TestApiError) => err.status === 403
      );
    }

    for (const blocked of ["/api/connect/targets", "/api/users", "/api/audit"]) {
      await assert.rejects(
        () => handle(blocked, undefined, "fintech-k8s", createError),
        (err: TestApiError) => err.status === 403
      );
      await assert.rejects(
        () => handle(blocked, undefined, "default", createError),
        (err: TestApiError) => err.status === 403
      );
    }
  });

  it("serves workspace read routes and returns 404 for unknown IDs", async () => {
    const baseUrl = "https://example.com/app/";
    const { fetcher } = makeMockFetcher({
      "https://example.com/app/playground-data/index.json": makeFixtureIndex(),
      "https://example.com/app/playground-data/workspaces/fintech-k8s.json": makeFixtureWorkspace(),
    });
    const handle = createStaticPlaygroundHandler(fetcher, { baseUrl });

    const topology = await handle<{ services: Array<{ id: string }> }>(
      "/api/topology",
      undefined,
      "fintech-k8s",
      createError
    );
    assert.equal(topology.services.length, 2);

    const diff = await handle<{ summary: { addedServices: number } }>(
      "/api/diff?from=snap-1",
      undefined,
      "fintech-k8s",
      createError
    );
    assert.equal(diff.summary.addedServices, 1);

    await assert.rejects(
      () => handle("/api/diff?from=missing", undefined, "fintech-k8s", createError),
      (err: TestApiError) => err.status === 404
    );

    const feed = await handle<{ entries: unknown[] }>(
      "/api/drift/feed?limit=99",
      undefined,
      "fintech-k8s",
      createError
    );
    assert.equal(feed.entries.length, 20);

    const digestDefault = await handle<{ title: string }>(
      "/api/drift/digest/preview",
      undefined,
      "fintech-k8s",
      createError
    );
    assert.equal(digestDefault.title, "Weekly Digest");

    const digestFrom = await handle<{ title: string }>(
      "/api/drift/digest/preview?from=snap-1",
      undefined,
      "fintech-k8s",
      createError
    );
    assert.equal(digestFrom.title, "Snapshot Digest");

    await assert.rejects(
      () => handle("/api/drift/digest/preview?from=unknown", undefined, "fintech-k8s", createError),
      (err: TestApiError) => err.status === 404
    );

    const snap = await handle<{ serviceId: string }>(
      "/api/services/svc%3Agateway/snapshot",
      undefined,
      "fintech-k8s",
      createError
    );
    assert.equal(snap.serviceId, "svc:gateway");

    await assert.rejects(
      () => handle("/api/services/svc%3Amissing/snapshot", undefined, "fintech-k8s", createError),
      (err: TestApiError) => err.status === 404
    );

    const versions = await handle<{ versions: Array<{ id: string }> }>(
      "/api/drafts/draft-1/versions",
      undefined,
      "fintech-k8s",
      createError
    );
    assert.equal(versions.versions[0].id, "ver-1");

    const missingVersions = await handle<{ versions: unknown[] }>(
      "/api/drafts/unknown-draft/versions",
      undefined,
      "fintech-k8s",
      createError
    );
    assert.deepEqual(missingVersions.versions, []);

    await assert.rejects(
      () => handle("/api/topology", undefined, "nonexistent-ws", createError),
      (err: TestApiError) => err.status === 404
    );
  });

  it("filters telemetry traces, logs, errors, and metrics faithfully", async () => {
    const baseUrl = "https://example.com/";
    const { fetcher } = makeMockFetcher({
      "https://example.com/playground-data/index.json": makeFixtureIndex(),
      "https://example.com/playground-data/workspaces/fintech-k8s.json": makeFixtureWorkspace(),
    });
    const handle = createStaticPlaygroundHandler(fetcher, { baseUrl });

    // Trace touches service via child span (tr-1) and root service (tr-3)
    const byService = await handle<{ traces: Array<{ traceId: string }> }>(
      "/api/telemetry/traces?service=svc:ledger",
      undefined,
      "fintech-k8s",
      createError
    );
    assert.deepEqual(
      byService.traces.map((t) => t.traceId),
      ["tr-1", "tr-3"]
    );

    const byError = await handle<{ traces: Array<{ traceId: string }> }>(
      "/api/telemetry/traces?status=error",
      undefined,
      "fintech-k8s",
      createError
    );
    assert.deepEqual(
      byError.traces.map((t) => t.traceId),
      ["tr-1"]
    );

    const bySlow = await handle<{ traces: Array<{ traceId: string }> }>(
      "/api/telemetry/traces?status=slow&limit=1",
      undefined,
      "fintech-k8s",
      createError
    );
    assert.deepEqual(
      bySlow.traces.map((t) => t.traceId),
      ["tr-1"]
    );

    const byQuery = await handle<{ traces: Array<{ traceId: string }> }>(
      "/api/telemetry/traces?q=SETTLE",
      undefined,
      "fintech-k8s",
      createError
    );
    assert.deepEqual(
      byQuery.traces.map((t) => t.traceId),
      ["tr-3"]
    );

    const detail = await handle<{ summary: { traceId: string } }>(
      "/api/telemetry/traces/tr-1",
      undefined,
      "fintech-k8s",
      createError
    );
    assert.equal(detail.summary.traceId, "tr-1");

    await assert.rejects(
      () => handle("/api/telemetry/traces/missing", undefined, "fintech-k8s", createError),
      (err: TestApiError) => err.status === 404
    );

    const logs = await handle<{ logs: Array<{ id: string }> }>(
      "/api/telemetry/logs?service=svc:ledger&traceId=tr-1&severity=error&q=timeout&limit=1",
      undefined,
      "fintech-k8s",
      createError
    );
    assert.deepEqual(
      logs.logs.map((l) => l.id),
      ["log-1"]
    );

    const errors = await handle<{ errors: Array<{ id: string }> }>(
      "/api/telemetry/errors?service=svc:gateway&limit=1",
      undefined,
      "fintech-k8s",
      createError
    );
    assert.deepEqual(
      errors.errors.map((e) => e.id),
      ["err-2"]
    );

    const svcMetrics = await handle<{ serviceId: string; operations: unknown[] }>(
      "/api/telemetry/metrics?service=svc:ledger",
      undefined,
      "fintech-k8s",
      createError
    );
    assert.equal(svcMetrics.serviceId, "svc:ledger");
    assert.equal(svcMetrics.operations.length, 1);

    const missingMetrics = await handle<{ serviceId: string; operations: unknown[] }>(
      "/api/telemetry/metrics?service=svc:unknown",
      undefined,
      "fintech-k8s",
      createError
    );
    assert.equal(missingMetrics.serviceId, "svc:unknown");
    assert.deepEqual(missingMetrics.operations, []);

    const allMetrics = await handle<{ serviceId: string; operations: unknown[] }>(
      "/api/telemetry/metrics",
      undefined,
      "fintech-k8s",
      createError
    );
    assert.equal(allMetrics.serviceId, "");
    assert.equal(allMetrics.operations.length, 1);
  });

  it("caches fetched JSON and evicts cache on rejected fetch so retries succeed", async () => {
    const baseUrl = "https://example.com/";
    let attempts = 0;
    const calls: string[] = [];
    const index = makeFixtureIndex();
    const ws = makeFixtureWorkspace();

    const fetcher = async (url: string): Promise<Response> => {
      calls.push(url);
      attempts += 1;
      if (url.endsWith("index.json")) {
        if (attempts === 1) {
          return new Response("boom", { status: 500 });
        }
        return new Response(JSON.stringify(index), { status: 200 });
      }
      if (url.endsWith("workspaces/fintech-k8s.json")) {
        if (attempts === 3) {
          throw new TypeError("network reset");
        }
        return new Response(JSON.stringify(ws), { status: 200 });
      }
      return new Response("missing", { status: 404 });
    };

    const handle = createStaticPlaygroundHandler(fetcher, { baseUrl });

    // First index fetch fails (500)
    await assert.rejects(
      () => handle("/api/auth/status", undefined, "default", createError),
      (err: TestApiError) => err.status === 500
    );

    // Retry succeeds and caches index
    await handle("/api/auth/status", undefined, "default", createError);
    await handle("/api/auth/me", undefined, "default", createError);
    assert.equal(calls.filter((u) => u.endsWith("index.json")).length, 2);

    // First workspace fetch throws network error and gets evicted
    await assert.rejects(
      () => handle("/api/topology", undefined, "fintech-k8s", createError),
      TypeError
    );

    // Retry succeeds and caches workspace bundle
    await handle("/api/topology", undefined, "fintech-k8s", createError);
    await handle("/api/layout", undefined, "fintech-k8s", createError);
    assert.equal(
      calls.filter((u) => u.endsWith("workspaces/fintech-k8s.json")).length,
      2
    );
  });
});
