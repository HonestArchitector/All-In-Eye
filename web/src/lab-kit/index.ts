import "./styles.css";

// React Components
export {
  ArchitectureWorkbench,
  LAB_EMPTY_TOPOLOGY as EMPTY_TOPOLOGY,
  type ArchitectureWorkbenchProps,
  type WorkbenchMode,
} from "./ArchitectureWorkbench";
export {
  LabServiceDrilldown,
  LabServiceDrilldown as ServiceDrilldown,
  type LabServiceDrilldownProps,
} from "./LabServiceDrilldown";
export { ServiceDrilldown as RawServiceDrilldown } from "../components/ServiceDrilldown";
export {
  TeamTopologiesPanel,
  type TeamTopologiesPanelProps,
} from "../components/TeamTopologiesPanel";

// Pure Domain Functions (Zero-AI, Deterministic)
export { boardToTopology, inferDraftEdgeKind, isBlankBoardMode } from "../domain/boardTopology";
export {
  buildMergedDiffView,
  computeHeuristicsDelta,
  computeTopologyDiff,
  type DiffStatus,
  type HeuristicsDiffMetric,
  type HeuristicsDiffSummary,
  type MergedDiffView,
} from "../domain/diff";
export { analyzeClientHeuristics } from "../domain/clientHeuristics";
export { computeBlastRadius } from "../domain/blastRadius";
export {
  cloneEdgeResiliencePolicy,
  describeEdgeResiliencePolicy,
  formatEdgeResiliencePill,
  hasActiveResiliencePolicy,
  RESILIENCE_BOUNDS,
  sanitizeEdgeResiliencePolicy,
} from "../domain/edgeResilience";
export {
  computeBreakingPointRps,
  computeStressBaselineDelta,
  createPinnedBaseline,
  DEFAULT_SIM_PROFILES,
  EDUCATIONAL_LOAD_MODEL_DISCLAIMER,
  extractBoardEdgeMeta,
  extractBoardNodeMeta,
  extractBoardSimProfiles,
  formatStressBriefForAI,
  generateStressScenarios,
  runStressRampUp,
  runStressTest,
  type PinnedStressBaseline,
  type StressBaselineDelta,
} from "../domain/stressSimulator";
export {
  ARCHITECTURE_LAYER_LABELS,
  ARCHITECTURE_PRESETS,
  createDraftNodeFromPreset,
  getArchitecturePreset,
  getPresetsByLayer,
  resolveNodeArchetype,
  type ArchitecturePreset,
} from "../domain/architecturePresets";
export {
  BOARD_TEMPLATES,
  buildBoardFromTemplate,
  FEATURED_STARTER_TEMPLATE_IDS,
  getFeaturedStarterTemplates,
  type BoardTemplate,
} from "../domain/boardTemplates";
export {
  captureObjectTemplateFromSelection,
} from "../domain/userTemplates";
export {
  evaluateArchitectureChallenge,
  formatChallengeResultForAI,
} from "../domain/challengeEvaluator";
export {
  analyzeTeamTopologies,
  deriveTeamsFromServiceOwners,
  formatTeamTopologiesBriefForAI,
  TEAM_INTERACTION_META,
  TEAM_KIND_META,
  type TeamInteractionMeta,
  type TeamKindMeta,
} from "../domain/teamTopologies";

// Shared Types
export type {
  AineFacts,
  ArchitectureAcceptanceCriteria,
  ArchitectureChallenge,
  ArchitectureChallengeMode,
  ArchitectureLayer,
  BulkheadPolicy,
  ChallengeCheckResult,
  ChallengeResult,
  CircuitBreakerFallback,
  CircuitBreakerPolicy,
  Container,
  ContainerKind,
  CrossTeamCouplingFinding,
  CrossTeamSharedDbFinding,
  DatastoreRole,
  DraftContainer,
  DraftContainerKind,
  DraftEdge,
  DraftNode,
  DraftNodeKind,
  DraftNote,
  DraftOverlay,
  Edge,
  EdgeDirection,
  EdgeKind,
  EdgeResiliencePolicy,
  FactEdge,
  FactModule,
  FactType,
  HeuristicFinding,
  HeuristicKind,
  NodeArchetype,
  NodePosition,
  NodeSimProfile,
  RateLimitPolicy,
  Resource,
  ResourceBinding,
  ResourceKind,
  RetryPolicy,
  Service,
  ServiceSnapshotResponse,
  StressBottleneck,
  StressBottleneckCause,
  StressChaosConfig,
  StressEdgeMeta,
  StressEdgeMetrics,
  StressNodeMeta,
  StressNodeMetrics,
  StressNodeStatus,
  StressRampUpFrame,
  StressRampUpResult,
  StressReport,
  StressScenario,
  StressScenarioKind,
  Team,
  TeamCognitiveLoad,
  TeamInteraction,
  TeamInteractionKind,
  TeamKind,
  TeamTopologiesFindings,
  Topology,
  TopologyDiff,
  TopologyDiffRef,
  TopologyDiffSummary,
} from "../domain/types";
