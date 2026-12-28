import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_MONO_FONT, DEFAULT_SANS_FONT, inlineSvgTypography } from "./canvasExport.ts";
import { sanitizeSvgElement } from "./svgSanitize.ts";

interface FakeAttr {
  name: string;
  value: string;
}

class FakeElement {
  localName: string;
  nodeName: string;
  attrs: Map<string, FakeAttr>;
  children: FakeElement[];
  parent: FakeElement | null;

  constructor(
    tag: string,
    attrs: Record<string, string> = {},
    children: FakeElement[] = []
  ) {
    const bare = tag.includes(":") ? tag.slice(tag.lastIndexOf(":") + 1) : tag;
    this.localName = bare;
    this.nodeName = tag;
    this.attrs = new Map();
    for (const [k, v] of Object.entries(attrs)) {
      this.attrs.set(k, { name: k, value: v });
    }
    this.children = children;
    this.parent = null;
    for (const child of children) {
      child.parent = this;
    }
  }

  get attributes(): FakeAttr[] {
    return Array.from(this.attrs.values());
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name)?.value ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, { name, value });
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  remove(): void {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
}

describe("inlineSvgTypography", () => {
  it("sets root font-family, resolves CSS font variables in attrs/styles, and survives sanitizeSvgElement", () => {
    const plainText = new FakeElement("text", { x: "10", y: "20" });
    const inheritSpan = new FakeElement("tspan", { "font-family": "inherit" });
    const monoText = new FakeElement("text", { "font-family": "var(--font-mono)" });
    const styledText = new FakeElement("text", {
      style: "font-family: var(--font-sans); font-weight: 600;",
    });
    const monoStyledText = new FakeElement("text", {
      style: "font-family: var(--font-mono, monospace); fill: #111;",
    });
    const root = new FakeElement("svg", {}, [
      plainText,
      inheritSpan,
      monoText,
      styledText,
      monoStyledText,
    ]);

    inlineSvgTypography(root as unknown as SVGSVGElement);
    sanitizeSvgElement(root as unknown as Element);

    assert.equal(root.getAttribute("font-family"), DEFAULT_SANS_FONT);
    assert.equal(plainText.getAttribute("font-family"), DEFAULT_SANS_FONT);
    assert.equal(inheritSpan.getAttribute("font-family"), DEFAULT_SANS_FONT);
    assert.equal(monoText.getAttribute("font-family"), DEFAULT_MONO_FONT);
    assert.equal(
      styledText.getAttribute("style"),
      `font-family: ${DEFAULT_SANS_FONT}; font-weight: 600;`
    );
    assert.equal(
      monoStyledText.getAttribute("style"),
      `font-family: ${DEFAULT_MONO_FONT}; fill: #111;`
    );
  });

  it("uses explicit custom sans/mono fonts when provided", () => {
    const text = new FakeElement("text", {});
    const mono = new FakeElement("text", { "font-family": "var(--font-mono)" });
    const root = new FakeElement("svg", {}, [text, mono]);

    inlineSvgTypography(
      root as unknown as SVGSVGElement,
      undefined,
      "Inter, sans-serif",
      "JetBrains Mono, monospace"
    );

    assert.equal(root.getAttribute("font-family"), "Inter, sans-serif");
    assert.equal(text.getAttribute("font-family"), "Inter, sans-serif");
    assert.equal(mono.getAttribute("font-family"), "JetBrains Mono, monospace");
  });
});
