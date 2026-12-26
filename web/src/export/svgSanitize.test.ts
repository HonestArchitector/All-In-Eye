import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isSafeSvgHref, isSafeSvgUrlAttr, sanitizeSvgElement } from "./svgSanitize.ts";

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

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  remove(): void {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
}

describe("isSafeSvgHref", () => {
  it("allows empty strings, internal #fragments, and http(s) URLs", () => {
    assert.equal(isSafeSvgHref(""), true);
    assert.equal(isSafeSvgHref("#arrow"), true);
    assert.equal(isSafeSvgHref("https://example.com/docs"), true);
    assert.equal(isSafeSvgHref("http://example.com/a"), true);
  });

  it("rejects javascript:, vbscript:, data:, control chars, and protocol-relative URLs", () => {
    assert.equal(isSafeSvgHref("javascript:alert(1)"), false);
    assert.equal(isSafeSvgHref("JaVaScRiPt:alert(1)"), false);
    assert.equal(isSafeSvgHref("java\u0009script:alert(1)"), false);
    assert.equal(isSafeSvgHref("vbscript:msgbox(1)"), false);
    assert.equal(isSafeSvgHref("data:text/html,<script>alert(1)</script>"), false);
    assert.equal(isSafeSvgHref("//evil.example/payload"), false);
  });
});

describe("sanitizeSvgElement", () => {
  it("removes dangerous tags, on* handlers, unsafe hrefs, and unsafe styles while keeping safe nodes", () => {
    const safePath = new FakeElement("path", {
      d: "M0 0 L10 10",
      "marker-end": "url(#arrow)",
      onclick: "alert(1)",
      style: "fill: none; stroke: #333;",
    });
    const safeUse = new FakeElement("use", {
      href: "#icon-db",
      "xlink:href": "javascript:alert(2)",
    });
    const badStyleText = new FakeElement("text", {
      style: "background-image: url(https://evil.example/track.png)",
      ONMOUSEOVER: "alert(3)",
    });
    const script = new FakeElement("script", {}, []);
    const foreign = new FakeElement("svg:foreignObject", {}, []);
    const iframe = new FakeElement("iframe", {}, []);
    const root = new FakeElement("svg", { onload: "evil()" }, [
      safePath,
      safeUse,
      badStyleText,
      script,
      foreign,
      iframe,
    ]);

    sanitizeSvgElement(root as unknown as Element);

    assert.deepEqual(
      root.children.map((c) => c.nodeName),
      ["path", "use", "text"]
    );
    assert.equal(root.attrs.has("onload"), false);
    assert.equal(safePath.attrs.has("onclick"), false);
    assert.equal(safePath.attrs.get("d")?.value, "M0 0 L10 10");
    assert.equal(safePath.attrs.get("style")?.value, "fill: none; stroke: #333;");
    assert.equal(safeUse.attrs.get("href")?.value, "#icon-db");
    assert.equal(safeUse.attrs.has("xlink:href"), false);
    assert.equal(badStyleText.attrs.has("style"), false);
    assert.equal(badStyleText.attrs.has("ONMOUSEOVER"), false);
  });

  it("removes style, animate, set, feImage, prefixed href, external image/use href, and obfuscated styles", () => {
    const styleEl = new FakeElement("style", {}, []);
    const animateEl = new FakeElement("animate", {}, []);
    const setEl = new FakeElement("set", {}, []);
    const feImageEl = new FakeElement("feImage", {}, []);
    const customPrefixUse = new FakeElement("use", {
      "x:href": "https://evil.example/sprite.svg#icon",
    });
    const externalImage = new FakeElement("image", {
      href: "https://evil.example/track.png",
    });
    const internalUse = new FakeElement("use", {
      "x:href": "#safe-local",
    });
    const escapedStyle = new FakeElement("rect", {
      style: "background: \\75 rl(https://evil.example/a)",
    });
    const importStyle = new FakeElement("rect", {
      style: "@import url(#ignored);",
    });
    const commentStyle = new FakeElement("rect", {
      style: "background: url/**/(https://evil.example/b)",
    });
    const root = new FakeElement("svg", {}, [
      styleEl,
      animateEl,
      setEl,
      feImageEl,
      customPrefixUse,
      externalImage,
      internalUse,
      escapedStyle,
      importStyle,
      commentStyle,
    ]);

    sanitizeSvgElement(root as unknown as Element);

    assert.deepEqual(
      root.children.map((c) => c.nodeName),
      ["use", "image", "use", "rect", "rect", "rect"]
    );
    assert.equal(customPrefixUse.attrs.has("x:href"), false);
    assert.equal(externalImage.attrs.has("href"), false);
    assert.equal(internalUse.attrs.get("x:href")?.value, "#safe-local");
    assert.equal(escapedStyle.attrs.has("style"), false);
    assert.equal(importStyle.attrs.has("style"), false);
    assert.equal(commentStyle.attrs.has("style"), false);
  });

  it("allows internal url(#id) refs and plain values on paint/reference attributes while blocking unsafe urls", () => {
    assert.equal(isSafeSvgUrlAttr("none"), true);
    assert.equal(isSafeSvgUrlAttr("#1e293b"), true);
    assert.equal(isSafeSvgUrlAttr("url(#grad)"), true);
    assert.equal(isSafeSvgUrlAttr("url('#grad') red"), true);
    assert.equal(isSafeSvgUrlAttr('url("#arrow-end")'), true);
    assert.equal(isSafeSvgUrlAttr("url(#)"), false);
    assert.equal(isSafeSvgUrlAttr("url(http://evil.example/sprite.svg#a)"), false);
    assert.equal(isSafeSvgUrlAttr("url(https://evil.example/sprite.svg#a)"), false);
    assert.equal(isSafeSvgUrlAttr("url(data:image/svg+xml,<svg/>)"), false);
    assert.equal(isSafeSvgUrlAttr("url(javascript:alert(1))"), false);
    assert.equal(isSafeSvgUrlAttr("url(//evil.example/x.svg#a)"), false);
    assert.equal(isSafeSvgUrlAttr("url(#ok) url(https://evil.example/bad.svg#x)"), false);
    assert.equal(isSafeSvgUrlAttr("url(https://evil.example/unclosed"), false);
    assert.equal(isSafeSvgUrlAttr("javascript:alert(1)"), false);
    assert.equal(isSafeSvgUrlAttr("url(\u0009https://evil.example/x)"), false);

    const safeEl = new FakeElement("path", {
      fill: "url(#grad)",
      stroke: "url('#stroke-grad')",
      filter: 'url("#card-shadow")',
      "clip-path": "url(#clip-box)",
      mask: "url(#fade-mask)",
      "marker-start": "url(#arrow-start)",
      "marker-mid": "url(#dot-mid)",
      "marker-end": "url(#arrow-end)",
    });
    const unsafeEl = new FakeElement("path", {
      fill: "url(https://evil.example/paint.svg#p)",
      stroke: "url(http://evil.example/stroke.svg#s)",
      filter: "url(data:image/svg+xml;base64,PHN2Zy8+)",
      "clip-path": "url(javascript:alert(1))",
      mask: "url(//evil.example/mask.svg#m)",
      "marker-start": "url(#safe) url(https://evil.example/m.svg#x)",
      "marker-mid": "javascript:alert(2)",
      "marker-end": "url(data:text/html,evil)",
    });
    const obfuscatedEl = new FakeElement("rect", {
      fill: "\\75 rl(https://evil.example/a)",
      stroke: "url/**/(https://evil.example/b)",
      filter: "url(java\u0009script:alert(3))",
    });
    const root = new FakeElement("svg", {}, [safeEl, unsafeEl, obfuscatedEl]);

    sanitizeSvgElement(root as unknown as Element);

    assert.equal(safeEl.attrs.get("fill")?.value, "url(#grad)");
    assert.equal(safeEl.attrs.get("stroke")?.value, "url('#stroke-grad')");
    assert.equal(safeEl.attrs.get("filter")?.value, 'url("#card-shadow")');
    assert.equal(safeEl.attrs.get("clip-path")?.value, "url(#clip-box)");
    assert.equal(safeEl.attrs.get("mask")?.value, "url(#fade-mask)");
    assert.equal(safeEl.attrs.get("marker-start")?.value, "url(#arrow-start)");
    assert.equal(safeEl.attrs.get("marker-mid")?.value, "url(#dot-mid)");
    assert.equal(safeEl.attrs.get("marker-end")?.value, "url(#arrow-end)");

    for (const attr of [
      "fill",
      "stroke",
      "filter",
      "clip-path",
      "mask",
      "marker-start",
      "marker-mid",
      "marker-end",
    ]) {
      assert.equal(unsafeEl.attrs.has(attr), false, `expected ${attr} to be stripped`);
    }

    assert.equal(obfuscatedEl.attrs.has("fill"), false);
    assert.equal(obfuscatedEl.attrs.has("stroke"), false);
    assert.equal(obfuscatedEl.attrs.has("filter"), false);
  });
});
