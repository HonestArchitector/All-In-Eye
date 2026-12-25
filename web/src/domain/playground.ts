export interface PlaygroundShowcase {
  id: string;
  label: string;
}

export const PLAYGROUND_DEFAULT_WORKSPACE = "ecommerce-outbox";

export const PLAYGROUND_DOCKER_COMMAND =
  "docker run --rm -p 8080:8080 -e AINE_DB=:memory: ghcr.io/honestarchitector/aine:latest -playground";

export const PLAYGROUND_SHOWCASES: readonly PlaygroundShowcase[] = [
  { id: "ecommerce-outbox", label: "E-Commerce" },
  { id: "fintech-k8s", label: "FinTech K8s" },
  { id: "monolith-migration", label: "Monolith" },
  { id: "ai-streaming", label: "AI / RAG" },
];

export function shouldRedirectToPlaygroundDefault(
  playgroundMode: boolean,
  queryWorkspace: string | undefined,
  activeWorkspaceId: string,
  availableWorkspaceIds: string[]
): boolean {
  if (!playgroundMode) return false;
  if (queryWorkspace && queryWorkspace.trim() !== "") return false;
  if (activeWorkspaceId !== "default") return false;
  return availableWorkspaceIds.includes(PLAYGROUND_DEFAULT_WORKSPACE);
}
