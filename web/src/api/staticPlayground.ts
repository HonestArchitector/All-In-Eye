import type {
  ArchitectureDigestPreview,
  AuthMe,
  AuthStatus,
  ChangeFeedResponse,
  DraftOverlay,
  DraftVersion,
  ErrorGroup,
  HeuristicFinding,
  LogRecord,
  NodePosition,
  ResourceBinding,
  ServiceMetrics,
  ServiceSnapshotResponse,
  TelemetrySummary,
  Topology,
  TopologyDiff,
  TopologySnapshotMeta,
  TraceDetail,
  TraceSummary,
  UserFlow,
  Workspace,
} from "../domain/types.ts";

declare const __AINE_STATIC_PLAYGROUND__: boolean | undefined;

export function isStaticPlaygroundMode(): boolean {
  return (
    typeof __AINE_STATIC_PLAYGROUND__ !== "undefined" &&
    __AINE_STATIC_PLAYGROUND__ === true
  );
}

export interface StaticPlaygroundIndex {
  authStatus: AuthStatus;
  authMe: AuthMe;
  workspaces: Workspace[];
  defaultWorkspace: string;
}

export interface StaticPlaygroundTelemetry {
  summary: TelemetrySummary;
  traces: TraceSummary[];
  traceDetails: Record<string, TraceDetail>;
  logs: LogRecord[];
  errors: ErrorGroup[];
  metricsAll: ServiceMetrics;
  metricsByService: Record<string, ServiceMetrics>;
}

export interface StaticPlaygroundWorkspaceBundle {
  topology: Topology;
  layout: Record<string, NodePosition>;
  heuristics: HeuristicFinding[];
  bindings: ResourceBinding[];
  drafts: DraftOverlay[];
  draftVersions: Record<string, DraftVersion[]>;
  flows: UserFlow[];
  snapshots: TopologySnapshotMeta[];
  diffs: Record<string, TopologyDiff>;
  changeFeed: ChangeFeedResponse;
  digestPreviews: Record<string, ArchitectureDigestPreview>;
  serviceSnapshots: Record<string, ServiceSnapshotResponse>;
  telemetry: StaticPlaygroundTelemetry;
}

export type StaticErrorFactory = (
  message: string,
  status: number,
  code?: string
) => Error;

export type StaticFetcher = (
  input: string,
  init?: RequestInit
) => Promise<Response>;

export interface StaticPlaygroundHandlerOptions {
  baseUrl?: string;
}

function defaultCreateError(
  message: string,
  status: number,
  code?: string
): Error {
  const err = new Error(message) as Error & { status: number; code?: string };
  err.status = status;
  if (code !== undefined) err.code = code;
  return err;
}

function hasOwn<T extends object>(obj: T | undefined, key: string): boolean {
  return obj !== undefined && Object.prototype.hasOwnProperty.call(obj, key);
}

function safeDecodeURIComponent(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function parseLimit(raw: string | null, defaultVal: number, maxVal: number): number {
  const n = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(n) || n <= 0 || n > maxVal) {
    return defaultVal;
  }
  return n;
}

function clampLimit(raw: string | null, defaultVal: number, minVal: number, maxVal: number): number {
  const n = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(n) || n <= 0) {
    return defaultVal;
  }
  return Math.max(minVal, Math.min(maxVal, n));
}

export function resolvePlaygroundDataUrl(relPath: string, baseUrl?: string): string {
  const rawBase =
    baseUrl ??
    (typeof window !== "undefined" ? window.location.href : "http://localhost/");
  const withoutHashOrQuery = rawBase.split(/[?#]/, 1)[0];
  const dir = withoutHashOrQuery
    .replace(/index\.html$/i, "")
    .replace(/\/?$/, "/");
  return `${dir}playground-data/${relPath}`;
}

function traceTouchesService(
  trace: TraceSummary,
  traceDetails: Record<string, TraceDetail>,
  serviceId: string
): boolean {
  if (hasOwn(traceDetails, trace.traceId)) {
    const detail = traceDetails[trace.traceId];
    if (detail?.spans) {
      return detail.spans.some(
        (sp) => sp.serviceId === serviceId || sp.targetNodeId === serviceId
      );
    }
  }
  return trace.rootServiceId === serviceId;
}

export function createStaticPlaygroundHandler(
  fetcher: StaticFetcher,
  options?: StaticPlaygroundHandlerOptions
) {
  let indexPromise: Promise<StaticPlaygroundIndex> | null = null;
  const workspacePromises = new Map<string, Promise<StaticPlaygroundWorkspaceBundle>>();

  function fetchJson<T>(
    relPath: string,
    createError: StaticErrorFactory
  ): Promise<T> {
    const url = resolvePlaygroundDataUrl(relPath, options?.baseUrl);
    return fetcher(url, { method: "GET" }).then(async (res) => {
      if (!res.ok) {
        throw createError(
          `failed to load playground data (${res.status})`,
          res.status
        );
      }
      return (await res.json()) as T;
    });
  }

  function loadIndex(
    createError: StaticErrorFactory
  ): Promise<StaticPlaygroundIndex> {
    if (!indexPromise) {
      const pending = fetchJson<StaticPlaygroundIndex>("index.json", createError);
      indexPromise = pending;
      pending.catch(() => {
        if (indexPromise === pending) {
          indexPromise = null;
        }
      });
    }
    return indexPromise;
  }

  function loadWorkspace(
    workspaceId: string,
    createError: StaticErrorFactory
  ): Promise<StaticPlaygroundWorkspaceBundle> {
    const existing = workspacePromises.get(workspaceId);
    if (existing) {
      return existing;
    }
    const relPath = `workspaces/${encodeURIComponent(workspaceId)}.json`;
    const pending = fetchJson<StaticPlaygroundWorkspaceBundle>(relPath, createError);
    workspacePromises.set(workspaceId, pending);
    pending.catch(() => {
      if (workspacePromises.get(workspaceId) === pending) {
        workspacePromises.delete(workspaceId);
      }
    });
    return pending;
  }

  return async function handleRequest<T>(
    path: string,
    init?: RequestInit,
    workspaceId = "default",
    createError: StaticErrorFactory = defaultCreateError
  ): Promise<T> {
    const method = (init?.method ?? "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      throw createError(
        "write operations are disabled in read-only playground mode",
        403,
        "read_only_playground"
      );
    }

    const url = new URL(path, "http://static.local");
    const pathname = url.pathname;
    const qs = url.searchParams;

    if (
      pathname === "/api/auth/status" ||
      pathname === "/api/auth/me" ||
      pathname === "/api/workspaces"
    ) {
      const index = await loadIndex(createError);
      if (pathname === "/api/auth/status") {
        return index.authStatus as T;
      }
      if (pathname === "/api/auth/me") {
        return index.authMe as T;
      }
      return { workspaces: index.workspaces } as T;
    }

    const draftVersionsMatch = /^\/api\/drafts\/([^/]+)\/versions$/.exec(pathname);
    const serviceSnapshotMatch = /^\/api\/services\/([^/]+)\/snapshot$/.exec(pathname);
    const traceDetailMatch = /^\/api\/telemetry\/traces\/([^/]+)$/.exec(pathname);

    if (workspaceId === "default") {
      switch (pathname) {
        case "/api/topology":
          return {
            schemaVersion: "1.0",
            services: [],
            containers: [],
            edges: [],
          } as T;
        case "/api/layout":
          return {} as T;
        case "/api/heuristics":
        case "/api/bindings":
        case "/api/drafts":
        case "/api/scrape/status":
          return [] as T;
        case "/api/flows":
          return { flows: [] } as T;
        case "/api/snapshots":
          return { snapshots: [] } as T;
        case "/api/drift/feed":
          return { workspaceId: "default", entries: [] } as T;
        case "/api/telemetry/summary":
          return {
            totalTraces: 0,
            totalLogs: 0,
            totalErrorGroups: 0,
            errorCountByService: {},
          } as T;
        case "/api/telemetry/traces":
          return { traces: [] } as T;
        case "/api/telemetry/logs":
          return { logs: [] } as T;
        case "/api/telemetry/errors":
          return { errors: [] } as T;
        case "/api/telemetry/metrics":
          return {
            serviceId: qs.get("service") ?? "",
            buckets: [],
            operations: [],
          } as T;
        case "/api/diff":
        case "/api/drift/digest/preview":
          throw createError("not found in default workspace", 404);
      }
      if (draftVersionsMatch || serviceSnapshotMatch || traceDetailMatch) {
        throw createError("not found in default workspace", 404);
      }
      throw createError(
        "endpoint is disabled in read-only playground mode",
        403,
        "read_only_playground"
      );
    }

    const isKnownWorkspaceRoute =
      pathname === "/api/topology" ||
      pathname === "/api/layout" ||
      pathname === "/api/heuristics" ||
      pathname === "/api/bindings" ||
      pathname === "/api/drafts" ||
      pathname === "/api/flows" ||
      pathname === "/api/snapshots" ||
      pathname === "/api/scrape/status" ||
      pathname === "/api/diff" ||
      pathname === "/api/drift/feed" ||
      pathname === "/api/drift/digest/preview" ||
      pathname === "/api/telemetry/summary" ||
      pathname === "/api/telemetry/traces" ||
      pathname === "/api/telemetry/logs" ||
      pathname === "/api/telemetry/errors" ||
      pathname === "/api/telemetry/metrics" ||
      draftVersionsMatch !== null ||
      serviceSnapshotMatch !== null ||
      traceDetailMatch !== null;

    if (!isKnownWorkspaceRoute) {
      throw createError(
        "endpoint is disabled in read-only playground mode",
        403,
        "read_only_playground"
      );
    }

    const index = await loadIndex(createError);
    if (!index.workspaces.some((w) => w.id === workspaceId)) {
      throw createError("workspace not found", 404);
    }

    const ws = await loadWorkspace(workspaceId, createError);

    switch (pathname) {
      case "/api/topology":
        return ws.topology as T;
      case "/api/layout":
        return (ws.layout ?? {}) as T;
      case "/api/heuristics":
        return (ws.heuristics ?? []) as T;
      case "/api/bindings":
        return (ws.bindings ?? []) as T;
      case "/api/drafts":
        return (ws.drafts ?? []) as T;
      case "/api/flows":
        return { flows: ws.flows ?? [] } as T;
      case "/api/snapshots":
        return { snapshots: ws.snapshots ?? [] } as T;
      case "/api/scrape/status":
        return [] as T;
      case "/api/diff": {
        const from = qs.get("from") ?? "";
        const to = qs.get("to") || "live";
        const key = `${from}|${to}`;
        if (!hasOwn(ws.diffs, key)) {
          throw createError("diff not found", 404);
        }
        return ws.diffs[key] as T;
      }
      case "/api/drift/feed": {
        const limit = clampLimit(qs.get("limit"), 20, 1, 20);
        const resp: ChangeFeedResponse = {
          workspaceId: ws.changeFeed.workspaceId,
          entries: (ws.changeFeed.entries ?? []).slice(0, limit),
        };
        if (ws.changeFeed.latestSnapshotId !== undefined) {
          resp.latestSnapshotId = ws.changeFeed.latestSnapshotId;
        }
        return resp as T;
      }
      case "/api/drift/digest/preview": {
        const from = qs.get("from") ?? "";
        const to = qs.get("to") ?? "";
        const key = from || to ? `${from}|${to || "live"}` : "";
        if (!hasOwn(ws.digestPreviews, key)) {
          throw createError("digest preview not found", 404);
        }
        return ws.digestPreviews[key] as T;
      }
      case "/api/telemetry/summary":
        return ws.telemetry.summary as T;
      case "/api/telemetry/traces": {
        const service = qs.get("service") ?? "";
        const sf = (qs.get("status") ?? "").trim().toLowerCase();
        const ql = (qs.get("q") ?? "").trim().toLowerCase();
        const limit = parseLimit(qs.get("limit"), 50, 200);
        const traceDetails = ws.telemetry.traceDetails ?? {};
        const traces: TraceSummary[] = [];
        for (const trace of ws.telemetry.traces ?? []) {
          if (traces.length >= limit) break;
          if (service && !traceTouchesService(trace, traceDetails, service)) {
            continue;
          }
          if (sf === "error" && !trace.hasError) {
            continue;
          }
          if (sf === "slow" && trace.durationMs < 200) {
            continue;
          }
          if (
            ql &&
            !trace.traceId.toLowerCase().includes(ql) &&
            !trace.rootOperation.toLowerCase().includes(ql) &&
            !trace.rootService.toLowerCase().includes(ql)
          ) {
            continue;
          }
          traces.push(trace);
        }
        return { traces } as T;
      }
      case "/api/telemetry/logs": {
        const service = qs.get("service") ?? "";
        const traceId = qs.get("traceId") ?? "";
        const sev = (qs.get("severity") ?? "").trim().toUpperCase();
        const ql = (qs.get("q") ?? "").trim().toLowerCase();
        const limit = parseLimit(qs.get("limit"), 100, 500);
        const logs: LogRecord[] = [];
        for (const rec of ws.telemetry.logs ?? []) {
          if (logs.length >= limit) break;
          if (service && rec.serviceId !== service) {
            continue;
          }
          if (traceId && rec.traceId !== traceId) {
            continue;
          }
          if (sev && sev !== "ALL" && rec.severity.toUpperCase() !== sev) {
            continue;
          }
          if (
            ql &&
            !rec.body.toLowerCase().includes(ql) &&
            !rec.service.toLowerCase().includes(ql) &&
            !(rec.traceId ?? "").toLowerCase().includes(ql)
          ) {
            continue;
          }
          logs.push(rec);
        }
        return { logs } as T;
      }
      case "/api/telemetry/errors": {
        const service = qs.get("service") ?? "";
        const limit = parseLimit(qs.get("limit"), 50, 200);
        const errors: ErrorGroup[] = [];
        for (const errGroup of ws.telemetry.errors ?? []) {
          if (errors.length >= limit) break;
          if (service && errGroup.serviceId !== service) {
            continue;
          }
          errors.push(errGroup);
        }
        return { errors } as T;
      }
      case "/api/telemetry/metrics": {
        const service = qs.get("service") ?? "";
        if (service) {
          if (hasOwn(ws.telemetry.metricsByService, service)) {
            return ws.telemetry.metricsByService[service] as T;
          }
          return {
            serviceId: service,
            buckets: [],
            operations: [],
          } as T;
        }
        return ws.telemetry.metricsAll as T;
      }
    }

    if (draftVersionsMatch) {
      const decodedId = safeDecodeURIComponent(draftVersionsMatch[1]);
      if (decodedId === null) {
        throw createError("invalid draft id", 400);
      }
      const versions = hasOwn(ws.draftVersions, decodedId)
        ? ws.draftVersions[decodedId]
        : [];
      return { versions } as T;
    }

    if (serviceSnapshotMatch) {
      const decodedId = safeDecodeURIComponent(serviceSnapshotMatch[1]);
      if (decodedId === null) {
        throw createError("invalid service id", 400);
      }
      if (!hasOwn(ws.serviceSnapshots, decodedId)) {
        throw createError("snapshot not found", 404);
      }
      return ws.serviceSnapshots[decodedId] as T;
    }

    if (traceDetailMatch) {
      const decodedTraceId = safeDecodeURIComponent(traceDetailMatch[1]);
      if (decodedTraceId === null) {
        throw createError("invalid trace id", 400);
      }
      if (!hasOwn(ws.telemetry.traceDetails, decodedTraceId)) {
        throw createError("trace not found in live buffer", 404);
      }
      return ws.telemetry.traceDetails[decodedTraceId] as T;
    }

    throw createError(
      "endpoint is disabled in read-only playground mode",
      403,
      "read_only_playground"
    );
  };
}

const defaultStaticHandler = createStaticPlaygroundHandler((input, init) =>
  fetch(input, init)
);

export function handleStaticPlaygroundRequest<T>(
  path: string,
  init: RequestInit | undefined,
  workspaceId: string,
  createError: StaticErrorFactory
): Promise<T> {
  return defaultStaticHandler<T>(path, init, workspaceId, createError);
}
