export type Source = "compose" | "otlp" | "beyla" | "k8s" | "snapshot" | "scrape" | "manual";

export type ContainerKind =
  | "postgres"
  | "mysql"
  | "mongodb"
  | "redis"
  | "kafka"
  | "rabbitmq"
  | "http"
  | "other";

export type ResourceKind =
  | "table"
  | "topic"
  | "queue"
  | "cache"
  | "endpoint"
  | "database";

export type EdgeKind = "db" | "cache" | "queue" | "http" | "depends_on";
export type EdgeDirection = "out" | "in" | "both";

export interface ServiceCatalog {
  description?: string;
  tier?: string;
  repoUrl?: string;
  runbookUrl?: string;
  dashboardUrl?: string;
  onCall?: string;
}

export interface Service {
  id: string;
  name: string;
  language?: string;
  owner?: string;
  ownerLocked?: boolean;
  domain?: string;
  health?: string;
  avgLatencyMs?: number;
  throughput?: string;
  catalog?: ServiceCatalog;
  source: Source;
  hasSnapshot: boolean;
  snapshotVersion?: string;
  lastSeen: string;
}

export interface Resource {
  id: string;
  containerId: string;
  name: string;
  kind: ResourceKind;
  ownerServices?: string[];
}

export interface Container {
  id: string;
  name: string;
  kind: ContainerKind;
  resources: Resource[];
}

export interface Edge {
  id: string;
  from: string;
  to: string;
  kind: EdgeKind;
  protocol?: string;
  direction: EdgeDirection;
  operations?: string[];
  avgLatencyMs?: number;
  p95LatencyMs?: number;
  errorCount?: number;
  errorRate?: number;
  rps?: number;
  throughput?: string;
  count: number;
  source: Source;
}

export interface Topology {
  schemaVersion: string;
  services: Service[];
  containers: Container[];
  edges: Edge[];
}

export interface NodePosition {
  x: number;
  y: number;
}

export type DraftContainerKind = ContainerKind | "domain";

export interface DraftContainer {
  id: string;
  name: string;
  kind: DraftContainerKind;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DraftNode {
  id: string;
  name: string;
  kind: "service" | "topic" | "table" | "cache";
  containerId?: string;
  x: number;
  y: number;
}

export interface DraftEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
  protocol?: string;
  direction?: EdgeDirection;
}

export interface DraftNote {
  id: string;
  text: string;
  x: number;
  y: number;
}

export type BoardStatus = "draft" | "in_review" | "approved" | "archived";

export interface BoardComment {
  id: string;
  targetId: string;
  author: string;
  text: string;
  x?: number;
  y?: number;
  resolved: boolean;
  createdAt: string;
}

export interface DraftOverlay {
  id: string;
  name: string;
  mode?: "fork" | "blank";
  status?: BoardStatus;
  revision?: number;
  isShared?: boolean;
  shareToken?: string;
  shareExpiresAt?: string;
  removedEdges: string[];
  addedContainers?: DraftContainer[];
  addedNodes: DraftNode[];
  addedEdges: DraftEdge[];
  notes: DraftNote[];
  comments?: BoardComment[];
  positions?: Record<string, NodePosition>;
  updatedAt?: string;
}

export interface DraftVersion {
  id: string;
  draftId: string;
  version: number;
  author?: string;
  summary?: string;
  status: BoardStatus;
  snapshot: DraftOverlay;
  createdAt: string;
}

export interface UserFlowStep {
  order: number;
  nodeId: string;
  edgeId?: string;
  title: string;
  note?: string;
}

export interface UserFlow {
  id: string;
  name: string;
  description?: string;
  steps: UserFlowStep[];
  updatedAt?: string;
}

export interface Workspace {
  id: string;
  name: string;
  description?: string;
  createdAt: string;
}

export interface SharedDraftView {
  workspaceId: string;
  workspaceName: string;
  draft: DraftOverlay;
  topology: Topology;
}

export type AuthRole = "viewer" | "editor" | "admin";

export interface AuthStatus {
  authEnabled: boolean;
  localAuthEnabled: boolean;
  setupRequired: boolean;
  playground: boolean;
}

export interface LocalUser {
  id: string;
  email: string;
  displayName?: string;
  role: AuthRole;
  workspaces?: string[];
  source?: string;
  externalId?: string;
  disabledAt?: string;
  createdAt: string;
  updatedAt: string;
  lastLoginAt?: string;
}

export interface UserInvite {
  id: string;
  email?: string;
  role: AuthRole;
  workspaces?: string[];
  createdBy?: string;
  createdAt: string;
  expiresAt: string;
  acceptedAt?: string;
  acceptedBy?: string;
  revokedAt?: string;
}

export interface InvitePreview {
  valid: boolean;
  email?: string;
  role: AuthRole;
  expiresAt: string;
}

export interface AuthMe {
  authEnabled: boolean;
  localAuthEnabled?: boolean;
  needsSetup?: boolean;
  authenticated?: boolean;
  playground?: boolean;
  subject: string;
  email?: string;
  role: AuthRole;
  workspaces?: string[];
  authMethod: string;
  user?: LocalUser;
}

export interface BoardPresenceEntry {
  clientId: string;
  subject: string;
  displayName: string;
  lastSeenAt: string;
}

export interface BoardEditLock {
  clientId: string;
  subject: string;
  displayName: string;
  acquiredAt: string;
  expiresAt: string;
}

export interface FactModule {
  id: string;
  layer?: string;
  files?: number;
  loc?: number;
}

export interface FactType {
  id: string;
  name: string;
  kind?: "struct" | "interface" | "class" | "record" | "func" | "type";
  moduleId: string;
}

export interface FactEdge {
  from: string;
  to: string;
  kind?: string;
}

export interface ServiceSnapshotResponse {
  serviceId: string;
  version: string;
  language: string;
  updatedAt: string;
  facts: {
    schemaVersion?: string;
    language?: string;
    modules?: FactModule[];
    edges?: FactEdge[];
    types?: FactType[];
    typeEdges?: FactEdge[];
  };
}

export type HeuristicKind =
  | "shared_db_table"
  | "orphan_resource"
  | "distributed_cycle"
  | "high_blast_radius"
  | "unowned_service";

export type ConfidenceLevel = "high" | "medium" | "low";

export interface HeuristicFinding {
  id: string;
  kind: HeuristicKind;
  title: string;
  fact: string;
  confidence: number;
  confidenceLevel: ConfidenceLevel;
  evidence: string[];
  nodeIds: string[];
  edgeIds: string[];
}

export interface ResourceBinding {
  resourceId: string;
  resourceName: string;
  serviceId: string;
  serviceName: string;
  moduleId: string;
  filePath?: string;
  symbol?: string;
  operation?: string;
  source: "explicit" | "inferred";
  confidence: number;
}

export interface ScrapeTargetStatus {
  name: string;
  kind: string;
  lastRun?: string;
  lastSuccess?: string;
  lastError?: string;
  discoveredResources: number;
  discoveredServices: number;
}

export interface TopologySnapshotMeta {
  id: string;
  label: string;
  createdAt: string;
  servicesCount: number;
  containersCount: number;
  resourcesCount: number;
  edgesCount: number;
}

export interface TopologyDiffRef {
  id: string;
  label: string;
}

export interface TopologyDiffSummary {
  addedServices: number;
  removedServices: number;
  addedContainers: number;
  removedContainers: number;
  addedResources: number;
  removedResources: number;
  addedEdges: number;
  removedEdges: number;
}

export interface TopologyDiff {
  from: TopologyDiffRef;
  to: TopologyDiffRef;
  summary: TopologyDiffSummary;
  addedServices: Service[];
  removedServices: Service[];
  addedContainers: Container[];
  removedContainers: Container[];
  addedResources: Resource[];
  removedResources: Resource[];
  addedEdges: Edge[];
  removedEdges: Edge[];
  base: Topology;
  target: Topology;
}

// ===== Weekly Architecture Drift Digest & In-UI Change Feed =====

export type ChangeFeedKind = "live_drift" | "weekly_digest" | "release_snapshot";

export interface HeuristicDeltaSummary {
  addedCount: number;
  resolvedCount: number;
  addedByKind: Record<string, number>;
  resolvedByKind: Record<string, number>;
}

export interface ChangeFeedEntry {
  id: string;
  kind: ChangeFeedKind;
  from: TopologyDiffRef;
  to: TopologyDiffRef;
  timestamp: string;
  hasChanges: boolean;
  structural: TopologyDiffSummary;
  heuristics: HeuristicDeltaSummary;
  summaryText: string;
  diffPath: string;
}

export interface ChangeFeedResponse {
  workspaceId: string;
  latestSnapshotId?: string;
  entries: ChangeFeedEntry[];
}

export interface ArchitectureDigestPreview {
  workspaceId: string;
  workspaceName: string;
  generatedAt: string;
  hasBaseline: boolean;
  from: TopologyDiffRef;
  to: TopologyDiffRef;
  hasChanges: boolean;
  structural: TopologyDiffSummary;
  heuristics: HeuristicDeltaSummary;
  newFindings: HeuristicFinding[];
  resolvedFindings: HeuristicFinding[];
  title: string;
  summary: string;
  diffPath?: string;
  diffUrl?: string;
  webhookCount: number;
}

export interface DigestSendResponse {
  status: string;
  workspaceId: string;
  hasChanges: boolean;
  webhookCount: number;
  from: TopologyDiffRef;
  to: TopologyDiffRef;
  summary: string;
  diffPath?: string;
  diffUrl?: string;
}


// ===== Observability Hub (OTLP Ring Buffer & Telemetry Drawer) =====

export interface TraceSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  serviceId: string;
  serviceName: string;
  targetNodeId?: string;
  operation: string;
  kind: string;
  startTime: string;
  durationMs: number;
  status: "ok" | "error";
  errorMessage?: string;
  attributes?: Record<string, string>;
}

export interface TraceSummary {
  traceId: string;
  rootServiceId: string;
  rootService: string;
  rootOperation: string;
  startTime: string;
  durationMs: number;
  spanCount: number;
  hasError: boolean;
  services: string[];
}

export interface TraceDetail {
  summary: TraceSummary;
  spans: TraceSpan[];
  nodeIds: string[];
}

export interface LogRecord {
  id: string;
  timestamp: string;
  serviceId: string;
  service: string;
  severity: "DEBUG" | "INFO" | "WARN" | "ERROR" | "FATAL";
  body: string;
  traceId?: string;
  spanId?: string;
  attributes?: Record<string, string>;
}

export interface ErrorGroup {
  id: string;
  serviceId: string;
  serviceName: string;
  signature: string;
  message: string;
  count: number;
  firstSeen: string;
  lastSeen: string;
  sampleTraceId?: string;
  stacktrace?: string;
}

export interface MetricBucket {
  timestamp: string;
  requests: number;
  errors: number;
  errorRate: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  rps: number;
}

export interface OperationStats {
  operation: string;
  kind: string;
  requests: number;
  errors: number;
  errorRate: number;
  avgMs: number;
  p95Ms: number;
}

export interface ServiceMetrics {
  serviceId: string;
  buckets: MetricBucket[];
  operations: OperationStats[];
}

export interface TelemetrySummary {
  totalTraces: number;
  totalLogs: number;
  totalErrorGroups: number;
  errorCountByService: Record<string, number>;
}

// ===== Manual + Connect Infrastructure Onboarding =====

export type ConnectKind = "postgres" | "kafka" | "rabbitmq" | "redis";

export interface ConnectTargetConfig {
  host?: string;
  port?: number;
  database?: string;
  username?: string;
  sslMode?: string;
  managementUrl?: string;
  vhost?: string;
  brokers?: string[];
  excludeInternal?: boolean;
  schemas?: string[];
  tls?: boolean;
}

export interface ConnectTarget {
  id: string;
  workspaceId: string;
  name: string;
  kind: ConnectKind;
  endpoint: string;
  config: ConnectTargetConfig;
  hasSecret: boolean;
  createdBy?: string;
  createdAt: string;
  lastRunAt?: string;
  lastSuccessAt?: string;
  lastError?: string;
  discoveredResources: number;
}

export interface ConnectTargetsResponse {
  enabled: boolean;
  allowPrivateNetworks: boolean;
  allowedCidrsCount: number;
  targets: ConnectTarget[];
}

export interface ConnectProbeRequest {
  name?: string;
  kind: ConnectKind;
  host?: string;
  port?: number;
  database?: string;
  username?: string;
  password?: string;
  sslMode?: string;
  managementUrl?: string;
  vhost?: string;
  brokers?: string[];
  excludeInternal?: boolean;
  schemas?: string[];
  tls?: boolean;
}

export interface ConnectProbeResponse {
  ok: boolean;
  latencyMs: number;
  kind: string;
  name: string;
  endpoint: string;
  discoveredResources: number;
  sampleResources: string[];
  error?: string;
  blockedBySSRF?: boolean;
}

export interface ConnectAttachResponse {
  target: ConnectTarget;
  topology: Topology;
  probeError?: string;
}
