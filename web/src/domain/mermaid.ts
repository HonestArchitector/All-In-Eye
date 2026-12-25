import type { DraftOverlay, Topology } from "./types.ts";

function safeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_]/g, "_");
}

// eslint-disable-next-line no-control-regex
const MERMAID_CTRL_RE = /[\r\n\u0000-\u001f\u007f]+/g;
const MAX_MERMAID_LABEL_LEN = 120;

function escapeLabel(raw: string): string {
  const normalized = raw.replace(MERMAID_CTRL_RE, " ").trim();
  const safe = normalized
    .replaceAll("%%", "% %")
    .replaceAll("#", "&#35;")
    .replaceAll(";", "&#59;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("[", "(")
    .replaceAll("]", ")")
    .replaceAll("(", "&#40;")
    .replaceAll(")", "&#41;")
    .replaceAll("|", "&#124;")
    .replaceAll("`", "&#96;");
  if (safe.length > MAX_MERMAID_LABEL_LEN) {
    return `${safe.slice(0, MAX_MERMAID_LABEL_LEN - 3)}...`;
  }
  return safe;
}

/**
 * Generates a clean Mermaid flowchart (LR) representation of the container-grouped topology,
 * including infrastructure subgraphs and optional Draft ("To-Be") additions/removals.
 */
export function exportToMermaid(topo: Topology, draft?: DraftOverlay | null): string {
  const lines: string[] = ["flowchart LR"];
  const removedSet = new Set(draft?.removedEdges ?? []);

  for (const svc of topo.services) {
    lines.push(`  ${safeId(svc.id)}["${escapeLabel(svc.name)}"]`);
  }

  for (const container of topo.containers) {
    lines.push(`  subgraph ${safeId(container.id)}["${escapeLabel(container.name)}"]`);
    if (container.resources.length === 0) {
      lines.push(`    ${safeId(container.id)}_empty["${escapeLabel(container.name)}"]`);
    } else {
      for (const res of container.resources) {
        lines.push(`    ${safeId(res.id)}("${escapeLabel(res.name)}")`);
      }
    }
    lines.push("  end");
  }

  if (draft) {
    for (const node of draft.addedNodes) {
      lines.push(`  ${safeId(node.id)}["[NEW] ${escapeLabel(node.name)}"]`);
    }
  }

  for (const edge of topo.edges) {
    const isRemoved = removedSet.has(edge.id);
    const labelParts = [...(edge.operations ?? [])];
    if (isRemoved) {
      labelParts.unshift("REMOVE");
    }
    const label = labelParts.length > 0 ? `|${escapeLabel(labelParts.join(", "))}|` : "";
    const arrow = isRemoved
      ? "-.->"
      : edge.direction === "both"
        ? "<-->"
        : "-->";
    lines.push(`  ${safeId(edge.from)} ${arrow}${label} ${safeId(edge.to)}`);
  }

  if (draft) {
    for (const edge of draft.addedEdges) {
      const label = edge.label ? `|NEW: ${escapeLabel(edge.label)}|` : "|NEW|";
      lines.push(`  ${safeId(edge.from)} ==>${label} ${safeId(edge.to)}`);
    }
  }

  return lines.join("\n") + "\n";
}
