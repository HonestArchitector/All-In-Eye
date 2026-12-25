export interface AtlasDeepLink {
  service?: string;
  view?: "map" | "architecture";
  module?: string;
  focus?: string;
  share?: string;
  workspace?: string;
  embed?: boolean;
  dropzone?: boolean;
  dropzoneDisabled?: boolean;
}

/**
 * Parses URL query parameters produced by Iris SDK / CLI / PR links and shared draft boards:
 *   ?service=svc:service-a&view=architecture&module=internal/orders
 *   ?focus=svc:service-b
 *   ?share=<token>
 *   ?workspace=payments
 *   ?dropzone=1 | ?mode=dropzone | ?dropzone=0
 */
export function parseDeepLink(search: string): AtlasDeepLink {
  const qs = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const service = qs.get("service")?.trim() || undefined;
  const rawView = qs.get("view")?.trim();
  const view = rawView === "architecture" || rawView === "map" ? rawView : undefined;
  const module = qs.get("module")?.trim() || undefined;
  const focus = qs.get("focus")?.trim() || undefined;
  const share = qs.get("share")?.trim() || undefined;
  const workspace = qs.get("workspace")?.trim() || undefined;
  const result: AtlasDeepLink = { service, view, module, focus, share, workspace };
  if (qs.get("embed") === "1" || qs.get("embed") === "true") {
    result.embed = true;
  }
  const dropzoneValues = qs.getAll("dropzone").map((v) => v.trim().toLowerCase());
  const rawMode = qs.get("mode")?.trim().toLowerCase();
  if (dropzoneValues.some((v) => v === "0" || v === "false")) {
    result.dropzoneDisabled = true;
  }
  if (dropzoneValues.some((v) => v === "1" || v === "true") || rawMode === "dropzone") {
    result.dropzone = true;
  }
  return result;
}

/**
 * Serializes an AtlasDeepLink into a clean query string (including leading "?" if non-empty).
 */
export function buildDeepLink(link: AtlasDeepLink): string {
  const qs = new URLSearchParams();
  if (link.workspace) qs.set("workspace", link.workspace);
  if (link.share) qs.set("share", link.share);
  if (link.service) qs.set("service", link.service);
  if (link.view && link.view !== "map") qs.set("view", link.view);
  if (link.module) qs.set("module", link.module);
  if (link.focus) qs.set("focus", link.focus);
  if (link.embed) qs.set("embed", "1");
  if (link.dropzoneDisabled) qs.set("dropzone", "0");
  else if (link.dropzone) qs.set("dropzone", "1");
  const encoded = qs.toString();
  return encoded ? `?${encoded}` : "";
}
