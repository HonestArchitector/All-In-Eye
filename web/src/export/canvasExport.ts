/**
 * Pure client-side SVG and high-DPI (2x) PNG export from the rendered Atlas SVG element.
 */
import { sanitizeSvgElement } from "./svgSanitize.ts";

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
