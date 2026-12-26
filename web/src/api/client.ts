import type {
  ArchitectureDigestPreview,
  AuthMe,
  AuthRole,
  AuthStatus,
  BoardComment,
  BoardEditLock,
  BoardPresenceEntry,
  BoardStatus,
  ChangeFeedResponse,
  ConnectAttachResponse,
  ConnectProbeRequest,
  ConnectProbeResponse,
  ConnectTarget,
  ConnectTargetsResponse,
  DigestSendResponse,
  DraftOverlay,
  DraftVersion,
  ErrorGroup,
  HeuristicFinding,
  InvitePreview,
  LocalUser,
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
  UserInvite,
  Workspace,
} from "../domain/types.ts";
import {
  handleStaticPlaygroundRequest,
  isStaticPlaygroundMode,
} from "./staticPlayground.ts";

let activeWorkspaceId = "default";

export class ApiError extends Error {
  status: number;
  code?: string;
  data?: Record<string, unknown>;

  constructor(message: string, status: number, code?: string, data?: Record<string, unknown>) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

export class RevisionConflictError extends ApiError {
  currentRevision: number;
  latestDraft: DraftOverlay;

  constructor(message: string, currentRevision: number, latestDraft: DraftOverlay) {
    super(message, 409, "revision_conflict");
    this.name = "RevisionConflictError";
    this.currentRevision = currentRevision;
    this.latestDraft = latestDraft;
  }
}

export class BoardLockedError extends ApiError {
  lock: BoardEditLock;

  constructor(message: string, lock: BoardEditLock) {
    super(message, 409, "board_locked");
    this.name = "BoardLockedError";
    this.lock = lock;
  }
}

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function setApiWorkspace(workspaceId: string): void {
  activeWorkspaceId = workspaceId.trim() || "default";
}

export function getApiWorkspace(): string {
  return activeWorkspaceId;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  if (isStaticPlaygroundMode()) {
    return handleStaticPlaygroundRequest<T>(
      path,
      init,
      activeWorkspaceId,
      (msg, status, code) => new ApiError(msg, status, code)
    );
  }
  const headers = new Headers(init?.headers);
  const method = (init?.method ?? "GET").toUpperCase();
  if (MUTATING_METHODS.has(method)) {
    headers.set("X-AINE-CSRF", "1");
  }
  if (activeWorkspaceId && activeWorkspaceId !== "default") {
    headers.set("X-Atlas-Workspace", activeWorkspaceId);
  }
  const res = await fetch(path, {
    ...init,
    method,
    headers,
    credentials: "same-origin",
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    let code: string | undefined;
    let parsed: Record<string, unknown> | undefined;
    try {
      const data = (await res.json()) as Record<string, unknown>;
      parsed = data;
      if (typeof data.error === "string" && data.error) msg = data.error;
      if (typeof data.code === "string" && data.code) code = data.code;
      if (res.status === 409 && code === "revision_conflict" && data.draft && typeof data.draft === "object") {
        const rev = typeof data.currentRevision === "number" ? data.currentRevision : 0;
        throw new RevisionConflictError(msg, rev, data.draft as DraftOverlay);
      }
      if (res.status === 409 && code === "board_locked" && data.lock && typeof data.lock === "object") {
        throw new BoardLockedError(msg, data.lock as BoardEditLock);
      }
    } catch (err) {
      if (err instanceof RevisionConflictError || err instanceof BoardLockedError) {
        throw err;
      }
      // keep default status text
    }
    if (res.status === 429) {
      const retryHeader = res.headers.get("Retry-After");
      const retrySecs = retryHeader ? Number.parseInt(retryHeader, 10) : NaN;
      if (Number.isFinite(retrySecs) && retrySecs > 0) {
        parsed = { ...(parsed ?? {}), retryAfterSeconds: retrySecs };
      }
    }
    throw new ApiError(msg, res.status, code, parsed);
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

  getAuthStatus(): Promise<AuthStatus> {
    return request<AuthStatus>("/api/auth/status");
  },

  getAuthMe(): Promise<AuthMe> {
    return request<AuthMe>("/api/auth/me");
  },

  setupAdmin(payload: {
    email: string;
    displayName: string;
    password: string;
  }): Promise<{ user: LocalUser; role: AuthRole; expiresAt: string }> {
    return request<{ user: LocalUser; role: AuthRole; expiresAt: string }>("/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  },

  login(payload: {
    email: string;
    password: string;
  }): Promise<{ user: LocalUser; expiresAt: string }> {
    return request<{ user: LocalUser; expiresAt: string }>("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  },

  logout(): Promise<{ status: string }> {
    return request<{ status: string }>("/api/auth/logout", {
      method: "POST",
    });
  },

  previewInvite(token: string): Promise<InvitePreview> {
    return request<InvitePreview>(`/api/auth/invites/${encodeURIComponent(token)}`);
  },

  acceptInvite(payload: {
    token: string;
    email: string;
    displayName: string;
    password: string;
  }): Promise<{ user: LocalUser; expiresAt: string }> {
    return request<{ user: LocalUser; expiresAt: string }>("/api/auth/invites/accept", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  },

  async listUsers(): Promise<LocalUser[]> {
    const res = await request<{ users: LocalUser[] }>("/api/users");
    return res.users ?? [];
  },

  async updateUser(
    id: string,
    patch: {
      displayName?: string;
      role?: AuthRole;
      workspaces?: string[];
      disabled?: boolean;
      password?: string;
    }
  ): Promise<LocalUser> {
    const res = await request<{ user: LocalUser }>(`/api/users/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    return res.user;
  },

  deleteUser(id: string): Promise<{ status: string }> {
    return request<{ status: string }>(`/api/users/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  async listInvites(): Promise<UserInvite[]> {
    const res = await request<{ invites: UserInvite[] }>("/api/users/invites");
    return res.invites ?? [];
  },

  createInvite(payload: {
    email?: string;
    role: AuthRole;
    workspaces?: string[];
    ttlHours?: number;
  }): Promise<{ invite: UserInvite; token: string; invitePath: string }> {
    return request<{ invite: UserInvite; token: string; invitePath: string }>("/api/users/invites", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  },

  revokeInvite(id: string): Promise<{ status: string }> {
    return request<{ status: string }>(`/api/users/invites/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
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

  getChangeFeed(limit = 20): Promise<ChangeFeedResponse> {
    const qs = new URLSearchParams({ limit: String(limit) });
    return request<ChangeFeedResponse>(`/api/drift/feed?${qs.toString()}`);
  },

  getDigestPreview(fromId?: string, toId?: string): Promise<ArchitectureDigestPreview> {
    const qs = new URLSearchParams();
    if (fromId) qs.set("from", fromId);
    if (toId) qs.set("to", toId);
    const query = qs.toString();
    return request<ArchitectureDigestPreview>(
      query ? `/api/drift/digest/preview?${query}` : "/api/drift/digest/preview"
    );
  },

  sendDriftDigest(opts?: {
    from?: string;
    to?: string;
    saveBaseline?: boolean;
  }): Promise<DigestSendResponse> {
    return request<DigestSendResponse>("/api/drift/digest/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(opts ?? {}),
    });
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

  updateDraftStatus(
    id: string,
    status: BoardStatus,
    summary?: string,
    revision?: number
  ): Promise<DraftOverlay> {
    const body: { status: BoardStatus; summary?: string; revision?: number } = { status };
    if (summary !== undefined) body.summary = summary;
    if (typeof revision === "number" && revision > 0) body.revision = revision;
    return request<DraftOverlay>(`/api/drafts/${encodeURIComponent(id)}/status`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  },

  addDraftComment(
    id: string,
    targetId: string,
    text: string,
    pin?: { x: number; y: number }
  ): Promise<{ comment: BoardComment; draft: DraftOverlay }> {
    const body: { targetId: string; text: string; x?: number; y?: number } = { targetId, text };
    if (
      pin &&
      Number.isFinite(pin.x) &&
      Number.isFinite(pin.y) &&
      pin.x >= -100_000 &&
      pin.x <= 100_000 &&
      pin.y >= -100_000 &&
      pin.y <= 100_000
    ) {
      body.x = pin.x;
      body.y = pin.y;
    }
    return request<{ comment: BoardComment; draft: DraftOverlay }>(
      `/api/drafts/${encodeURIComponent(id)}/comments`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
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

  restoreDraftVersion(id: string, versionId: string, revision?: number): Promise<DraftOverlay> {
    const init: RequestInit =
      typeof revision === "number" && revision > 0
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ revision }),
          }
        : { method: "POST" };
    return request<DraftOverlay>(
      `/api/drafts/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}/restore`,
      init
    );
  },

  heartbeatPresence(
    draftId: string,
    clientId: string,
    displayName?: string
  ): Promise<{ participants: BoardPresenceEntry[]; lock: BoardEditLock | null }> {
    return request<{ participants: BoardPresenceEntry[]; lock: BoardEditLock | null }>(
      `/api/drafts/${encodeURIComponent(draftId)}/presence`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientId, displayName }),
      }
    );
  },

  leavePresence(draftId: string, clientId: string): Promise<{ status: string }> {
    const qs = new URLSearchParams({ clientId });
    return request<{ status: string }>(
      `/api/drafts/${encodeURIComponent(draftId)}/presence?${qs.toString()}`,
      { method: "DELETE" }
    );
  },

  acquireDraftLock(
    draftId: string,
    clientId: string,
    options?: { displayName?: string; force?: boolean }
  ): Promise<{ acquired: boolean; lock: BoardEditLock; revision: number; draft?: DraftOverlay }> {
    return request<{ acquired: boolean; lock: BoardEditLock; revision: number; draft?: DraftOverlay }>(
      `/api/drafts/${encodeURIComponent(draftId)}/lock`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientId,
          displayName: options?.displayName,
          force: Boolean(options?.force),
        }),
      }
    );
  },

  releaseDraftLock(draftId: string, clientId: string): Promise<{ released: boolean }> {
    const qs = new URLSearchParams({ clientId });
    return request<{ released: boolean }>(
      `/api/drafts/${encodeURIComponent(draftId)}/lock?${qs.toString()}`,
      { method: "DELETE" }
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
