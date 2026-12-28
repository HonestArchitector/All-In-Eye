/**
 * Pure client-side SVG and high-DPI (2x) PNG export from the rendered Atlas SVG element.
 */
import { sanitizeSvgElement } from "./svgSanitize.ts";

export const DEFAULT_SANS_FONT = '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
export const DEFAULT_MONO_FONT = '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

function resolveFontVar(name: "--font-sans" | "--font-mono", fallback: string): string {
  if (typeof window === "undefined" || typeof document === "undefined" || typeof window.getComputedStyle !== "function") {
    return fallback;
  }
  const value = window.getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  if (!value || value.includes("var(")) {
    return fallback;
  }
  return value;
}

function replaceFontVars(raw: string, sansFont: string, monoFont: string): string {
  return raw
    .replace(/var\(\s*--font-mono(?:\s*,[^)]*)?\)/gi, monoFont)
    .replace(/var\(\s*--font-sans(?:\s*,[^)]*)?\)/gi, sansFont);
}

function normalizedSvgTag(el: Element): string {
  const local = el.localName || el.nodeName || "";
  const colonIdx = local.lastIndexOf(":");
  const bare = colonIdx >= 0 ? local.slice(colonIdx + 1) : local;
  return bare.toLowerCase();
}

function collectElements(root: Element): Element[] {
  const out: Element[] = [];
  const stack: Element[] = [root];
  while (stack.length > 0) {
    const el = stack.pop()!;
    out.push(el);
    const children = el.children ?? [];
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push(children[i]);
    }
  }
  return out;
}

/**
 * Resolves CSS custom-property font stacks and ensures explicit font-family attributes on
 * exported SVG roots and text nodes so standalone SVG/PNG renders do not fall back to serif.
 */
export function inlineSvgTypography(
  clone: SVGSVGElement,
  sourceSvg?: SVGSVGElement,
  sansFont?: string,
  monoFont?: string
): void {
  const resolvedSans =
    sansFont && sansFont.trim() && !sansFont.includes("var(")
      ? sansFont.trim()
      : resolveFontVar("--font-sans", DEFAULT_SANS_FONT);
  const resolvedMono =
    monoFont && monoFont.trim() && !monoFont.includes("var(")
      ? monoFont.trim()
      : resolveFontVar("--font-mono", DEFAULT_MONO_FONT);

  clone.setAttribute("font-family", resolvedSans);

  const canCompute =
    typeof window !== "undefined" && typeof window.getComputedStyle === "function";
  const cloneEls = collectElements(clone);
  const sourceEls = sourceSvg ? collectElements(sourceSvg) : null;
  const alignSource = sourceEls !== null && sourceEls.length === cloneEls.length;

  for (let i = 0; i < cloneEls.length; i++) {
    const el = cloneEls[i];
    const fontFamilyAttr = el.getAttribute("font-family");
    if (fontFamilyAttr !== null) {
      const updated = replaceFontVars(fontFamilyAttr, resolvedSans, resolvedMono).trim();
      el.setAttribute("font-family", updated || resolvedSans);
    }

    const styleAttr = el.getAttribute("style");
    if (styleAttr !== null && styleAttr.includes("var(")) {
      el.setAttribute("style", replaceFontVars(styleAttr, resolvedSans, resolvedMono));
    }

    const tag = normalizedSvgTag(el);
    if (tag === "text" || tag === "tspan") {
      const current = el.getAttribute("font-family")?.trim() ?? "";
      if (!current || current.toLowerCase() === "inherit" || current.includes("var(")) {
        let computed = "";
        if (alignSource && canCompute) {
          const rawComputed = window.getComputedStyle(sourceEls![i]).fontFamily?.trim() ?? "";
          if (rawComputed && rawComputed.toLowerCase() !== "inherit" && !rawComputed.includes("var(")) {
            computed = rawComputed;
          }
        }
        el.setAttribute("font-family", computed || resolvedSans);
      }
    }
  }
}

function serializeSvg(svgEl: SVGSVGElement, bgColor: string): { xml: string; width: number; height: number } {
  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  const viewBox = svgEl.viewBox.baseVal;
  const width = Math.max(800, Math.round(viewBox?.width || svgEl.clientWidth || 1200));
  const height = Math.max(500, Math.round(viewBox?.height || svgEl.clientHeight || 760));

  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(width));
  clone.setAttribute("height", String(height));
  clone.setAttribute("viewBox", `0 0 ${width} ${height}`);

  // Reset pan/zoom group transform so export captures the full diagram cleanly.
  const viewport = clone.querySelector("g[data-atlas-viewport]");
  if (viewport) {
    viewport.setAttribute("transform", "translate(0, 0) scale(1)");
  }

  // Insert solid background rect for clean slides / RFC / Confluence embedding.
  const bg = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  bg.setAttribute("width", "100%");
  bg.setAttribute("height", "100%");
  bg.setAttribute("fill", bgColor);
  clone.insertBefore(bg, clone.firstChild);
  inlineSvgTypography(clone, svgEl);
  sanitizeSvgElement(clone);

  const xml = new XMLSerializer().serializeToString(clone);
  return { xml, width, height };
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadSvg(svgEl: SVGSVGElement, bgColor: string, filename = "aine-map.svg"): void {
  const { xml } = serializeSvg(svgEl, bgColor);
  const blob = new Blob([xml], { type: "image/svg+xml;charset=utf-8" });
  triggerDownload(blob, filename);
}

export async function downloadPng2x(
  svgEl: SVGSVGElement,
  bgColor: string,
  filename = "aine-map.png"
): Promise<void> {
  const { xml, width, height } = serializeSvg(svgEl, bgColor);
  const svgBlob = new Blob([xml], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(svgBlob);

  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = (err) => reject(err);
      img.src = url;
    });

    const scale = 2;
    const canvas = document.createElement("canvas");
    canvas.width = width * scale;
    canvas.height = height * scale;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas 2D context unavailable");
    }
    ctx.scale(scale, scale);
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error("PNG encoding failed"));
      }, "image/png");
    });
    triggerDownload(pngBlob, filename);
  } finally {
    URL.revokeObjectURL(url);
  }
}
