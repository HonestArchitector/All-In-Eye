import type {
  AuthMe,
  BoardComment,
  BoardStatus,
  ConnectAttachResponse,
  ConnectProbeRequest,
  ConnectProbeResponse,
  ConnectTarget,
  ConnectTargetsResponse,
  DraftOverlay,
  DraftVersion,
  ErrorGroup,
  HeuristicFinding,
  LogRecord,
  NodePosition,
  ResourceBinding,
  ScrapeTargetStatus,
  Service,
  ServiceMetrics,
  ServiceSnapshotResponse,
  SharedDraftView,
  TelemetrySummary,
  Topology,
  TopologyDiff,
  TopologySnapshotMeta,
  TraceDetail,
  TraceSummary,
  UserFlow,
  Workspace,
} from "../domain/types";

let activeWorkspaceId = "default";

export function setApiWorkspace(workspaceId: string): void {
  activeWorkspaceId = workspaceId.trim() || "default";
}

export function getApiWorkspace(): string {
  return activeWorkspaceId;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (activeWorkspaceId && activeWorkspaceId !== "default") {
    headers.set("X-Atlas-Workspace", activeWorkspaceId);
  }
  const res = await fetch(path, { ...init, headers });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) msg = data.error;
    } catch {
      // keep default status text
    }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

export const atlasApi = {
  getTopology(): Promise<Topology> {
    return request<Topology>("/api/topology");
  },

  seedDemo(): Promise<Topology> {
    return request<Topology>("/api/demo/seed", { method: "POST" });
  },

  resetTopology(): Promise<{ status: string }> {
    return request<{ status: string }>("/api/topology", { method: "DELETE" });
  },

  ingestCompose(yamlContent: string): Promise<Topology> {
    return request<Topology>("/api/ingest/compose", {
      method: "POST",
      headers: { "Content-Type": "text/yaml" },
      body: yamlContent,
    });
  },

  ingestKubernetes(yamlContent: string): Promise<Topology> {
    return request<Topology>("/api/ingest/k8s", {
      method: "POST",
      headers: { "Content-Type": "text/yaml" },
      body: yamlContent,
    });
  },

  updateServiceOwner(serviceId: string, owner: string): Promise<Service> {
    return request<Service>(`/api/services/${encodeURIComponent(serviceId)}/owner`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ owner }),
    });
  },

  ingestCodeowners(
    content: string
  ): Promise<{ matched: number; updated: number; skippedLocked: number; topology: Topology }> {
    return request<{ matched: number; updated: number; skippedLocked: number; topology: Topology }>(
      "/api/ingest/codeowners",
      {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: content,
      }
    );
  },

  ingestCatalog(yamlContent: string): Promise<{ imported: number; topology: Topology }> {
    return request<{ imported: number; topology: Topology }>("/api/ingest/catalog", {
      method: "POST",
      headers: { "Content-Type": "text/yaml" },
      body: yamlContent,
    });
  },

  getAuthMe(): Promise<AuthMe> {
    return request<AuthMe>("/api/auth/me");
  },

  async listWorkspaces(): Promise<Workspace[]> {
    const res = await request<{ workspaces: Workspace[] }>("/api/workspaces");
    return res.workspaces ?? [];
  },

  createWorkspace(name: string, description?: string): Promise<Workspace> {
    return request<Workspace>("/api/workspaces", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, description }),
    });
  },

  deleteWorkspace(id: string): Promise<{ status: string }> {
    return request<{ status: string }>(`/api/workspaces/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  shareDraft(id: string): Promise<{ shareToken: string; shareUrl: string; draft: DraftOverlay }> {
    return request<{ shareToken: string; shareUrl: string; draft: DraftOverlay }>(
      `/api/drafts/${encodeURIComponent(id)}/share`,
      { method: "POST" }
    );
  },

  revokeDraftShare(id: string): Promise<{ status: string; draft: DraftOverlay }> {
    return request<{ status: string; draft: DraftOverlay }>(
      `/api/drafts/${encodeURIComponent(id)}/share`,
      { method: "DELETE" }
    );
  },

  getSharedDraft(token: string): Promise<SharedDraftView> {
    return request<SharedDraftView>(`/api/share/${encodeURIComponent(token)}`);
  },

  getSnapshot(serviceId: string): Promise<ServiceSnapshotResponse> {
    return request<ServiceSnapshotResponse>(
      `/api/services/${encodeURIComponent(serviceId)}/snapshot`
    );
  },

  getLayout(): Promise<Record<string, NodePosition>> {
    return request<Record<string, NodePosition>>("/api/layout");
  },

  saveLayout(positions: Record<string, NodePosition>): Promise<{ status: string }> {
    return request<{ status: string }>("/api/layout", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(positions),
    });
  },

  listDrafts(): Promise<DraftOverlay[]> {
    return request<DraftOverlay[]>("/api/drafts");
  },

  saveDraft(draft: DraftOverlay): Promise<DraftOverlay> {
    return request<DraftOverlay>(`/api/drafts/${encodeURIComponent(draft.id)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(draft),
    });
  },

  deleteDraft(id: string): Promise<{ status: string }> {
    return request<{ status: string }>(`/api/drafts/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  getHeuristics(): Promise<HeuristicFinding[]> {
    return request<HeuristicFinding[]>("/api/heuristics");
  },

  getBindings(): Promise<ResourceBinding[]> {
    return request<ResourceBinding[]>("/api/bindings");
  },

  getScrapeStatus(): Promise<ScrapeTargetStatus[]> {
    return request<ScrapeTargetStatus[]>("/api/scrape/status");
  },

  runScrapers(): Promise<{ statuses: ScrapeTargetStatus[]; topology: Topology }> {
    return request<{ statuses: ScrapeTargetStatus[]; topology: Topology }>(
      "/api/scrape/run",
      { method: "POST" }
    );
  },

  listConnectTargets(): Promise<ConnectTargetsResponse> {
    return request<ConnectTargetsResponse>("/api/connect/targets");
  },

  probeConnectTarget(req: ConnectProbeRequest): Promise<ConnectProbeResponse> {
    return request<ConnectProbeResponse>("/api/connect/probe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
    });
  },

  attachConnectTarget(req: ConnectProbeRequest): Promise<ConnectAttachResponse> {
    return request<ConnectAttachResponse>("/api/connect/targets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
    });
  },

  syncConnectTarget(id: string): Promise<{ target: ConnectTarget; topology: Topology }> {
    return request<{ target: ConnectTarget; topology: Topology }>(
      `/api/connect/targets/${encodeURIComponent(id)}/sync`,
      { method: "POST" }
    );
  },

  deleteConnectTarget(id: string): Promise<{ status: string }> {
    return request<{ status: string }>(`/api/connect/targets/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  async listTopologySnapshots(): Promise<TopologySnapshotMeta[]> {
    const res = await request<{ snapshots: TopologySnapshotMeta[] }>("/api/snapshots");
    return res.snapshots ?? [];
  },

  createTopologySnapshot(label: string): Promise<TopologySnapshotMeta> {
    return request<TopologySnapshotMeta>("/api/snapshots", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label }),
    });
  },

  deleteTopologySnapshot(id: string): Promise<{ status: string }> {
    return request<{ status: string }>(`/api/snapshots/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  getTopologyDiff(fromId: string, toId = "live"): Promise<TopologyDiff> {
    const qs = new URLSearchParams({ from: fromId, to: toId });
    return request<TopologyDiff>(`/api/diff?${qs.toString()}`);
  },

  async listFlows(): Promise<UserFlow[]> {
    const res = await request<{ flows: UserFlow[] }>("/api/flows");
    return res.flows ?? [];
  },

  saveFlow(flow: UserFlow): Promise<UserFlow> {
    return request<UserFlow>(`/api/flows/${encodeURIComponent(flow.id)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(flow),
    });
  },

  deleteFlow(id: string): Promise<{ status: string }> {
    return request<{ status: string }>(`/api/flows/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  updateDraftStatus(id: string, status: BoardStatus, summary?: string): Promise<DraftOverlay> {
    return request<DraftOverlay>(`/api/drafts/${encodeURIComponent(id)}/status`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status, summary }),
    });
  },

  addDraftComment(
    id: string,
    targetId: string,
    text: string
  ): Promise<{ comment: BoardComment; draft: DraftOverlay }> {
    return request<{ comment: BoardComment; draft: DraftOverlay }>(
      `/api/drafts/${encodeURIComponent(id)}/comments`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetId, text }),
      }
    );
  },

  resolveDraftComment(id: string, commentId: string, resolved: boolean): Promise<DraftOverlay> {
    return request<DraftOverlay>(
      `/api/drafts/${encodeURIComponent(id)}/comments/${encodeURIComponent(commentId)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resolved }),
      }
    );
  },

  async listDraftVersions(id: string): Promise<DraftVersion[]> {
    const res = await request<{ versions: DraftVersion[] }>(
      `/api/drafts/${encodeURIComponent(id)}/versions`
    );
    return res.versions ?? [];
  },

  restoreDraftVersion(id: string, versionId: string): Promise<DraftOverlay> {
    return request<DraftOverlay>(
      `/api/drafts/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}/restore`,
      { method: "POST" }
    );
  },

  getTelemetrySummary(): Promise<TelemetrySummary> {
    return request<TelemetrySummary>("/api/telemetry/summary");
  },

  async getTelemetryTraces(params?: {
    service?: string;
    status?: string;
    q?: string;
    limit?: number;
  }): Promise<TraceSummary[]> {
    const qs = new URLSearchParams();
    if (params?.service) qs.set("service", params.service);
    if (params?.status) qs.set("status", params.status);
    if (params?.q) qs.set("q", params.q);
    if (params?.limit) qs.set("limit", String(params.limit));
    const res = await request<{ traces: TraceSummary[] }>(`/api/telemetry/traces?${qs.toString()}`);
    return res.traces ?? [];
  },

  getTelemetryTraceDetail(traceId: string): Promise<TraceDetail> {
    return request<TraceDetail>(`/api/telemetry/traces/${encodeURIComponent(traceId)}`);
  },

  async getTelemetryLogs(params?: {
    service?: string;
    traceId?: string;
    severity?: string;
    q?: string;
    limit?: number;
  }): Promise<LogRecord[]> {
    const qs = new URLSearchParams();
    if (params?.service) qs.set("service", params.service);
    if (params?.traceId) qs.set("traceId", params.traceId);
    if (params?.severity) qs.set("severity", params.severity);
    if (params?.q) qs.set("q", params.q);
    if (params?.limit) qs.set("limit", String(params.limit));
    const res = await request<{ logs: LogRecord[] }>(`/api/telemetry/logs?${qs.toString()}`);
    return res.logs ?? [];
  },

  async getTelemetryErrors(service?: string): Promise<ErrorGroup[]> {
    const qs = new URLSearchParams();
    if (service) qs.set("service", service);
    const res = await request<{ errors: ErrorGroup[] }>(`/api/telemetry/errors?${qs.toString()}`);
    return res.errors ?? [];
  },

  getTelemetryMetrics(service?: string): Promise<ServiceMetrics> {
    const qs = new URLSearchParams();
    if (service) qs.set("service", service);
    return request<ServiceMetrics>(`/api/telemetry/metrics?${qs.toString()}`);
  },
};
