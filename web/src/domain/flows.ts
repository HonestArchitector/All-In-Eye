import type { Topology, UserFlow } from "./types.ts";

export interface FlowHighlightSets {
  nodeIds: Set<string>;
  edgeIds: Set<string>;
}

/**
 * Returns the highlighted node and edge IDs up to and including `stepIndex`
 * so users can step through a named scenario (1 -> 2 -> 3 -> 4) visually on the map.
 */
export function getFlowHighlightSets(flow: UserFlow | null, stepIndex: number): FlowHighlightSets {
  const nodeIds = new Set<string>();
  const edgeIds = new Set<string>();
  if (!flow || flow.steps.length === 0 || stepIndex < 0) {
    return { nodeIds, edgeIds };
  }
  const limit = Math.min(stepIndex, flow.steps.length - 1);
  for (let i = 0; i <= limit; i++) {
    const step = flow.steps[i];
    if (step.nodeId) nodeIds.add(step.nodeId);
    if (step.edgeId) edgeIds.add(step.edgeId);
  }
  return { nodeIds, edgeIds };
}

/**
 * Exports a UserFlow to documentation-ready Markdown with an embedded Mermaid sequence block.
 */
export function exportFlowToMarkdown(flow: UserFlow, topology: Topology): string {
  const labelById = new Map<string, string>();
  for (const s of topology.services) labelById.set(s.id, s.name);
  for (const c of topology.containers) {
    labelById.set(c.id, c.name);
    for (const r of c.resources) labelById.set(r.id, `${c.name} / ${r.name}`);
  }

  const lines: string[] = [];
  lines.push(`# ${flow.name}`);
  if (flow.description) {
    lines.push("", flow.description);
  }
  lines.push("", "## Steps", "");
  for (const step of flow.steps) {
    const target = labelById.get(step.nodeId) ?? step.nodeId;
    lines.push(`${step.order}. **${step.title}** (\`${target}\`)${step.note ? ` — ${step.note}` : ""}`);
  }
  lines.push("", "```mermaid", "flowchart LR");
  for (let i = 0; i < flow.steps.length; i++) {
    const cur = flow.steps[i];
    const curLabel = (labelById.get(cur.nodeId) ?? cur.nodeId).replace(/"/g, "'");
    lines.push(`  S${i + 1}["${cur.order}. ${curLabel}"]`);
    if (i > 0) {
      const prevTitle = flow.steps[i - 1].title.replace(/"/g, "'");
      lines.push(`  S${i} -->|"${prevTitle}"| S${i + 1}`);
    }
  }
  lines.push("```", "");
  return lines.join("\n");
}
