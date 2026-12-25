// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/g;
const UNSAFE_STYLE_RE =
  /\\|\/\*|@import|behavior\s*:|-moz-binding\s*:|javascript:|expression\s*\(|url\s*\(\s*['"]?\s*(?!#)/i;

export const DANGEROUS_SVG_TAGS = new Set([
  "script",
  "foreignobject",
  "iframe",
  "object",
  "embed",
  "link",
  "meta",
  "base",
  "style",
  "animate",
  "animatetransform",
  "animatemotion",
  "set",
  "feimage",
]);

const FRAGMENT_ONLY_HREF_TAGS = new Set(["use", "image"]);

function normalizedTagName(el: Element): string {
  const local = el.localName || el.nodeName || "";
  const colonIdx = local.lastIndexOf(":");
  const bare = colonIdx >= 0 ? local.slice(colonIdx + 1) : local;
  return bare.toLowerCase();
}

function normalizedAttrName(attr: Attr): string {
  const raw = attr.localName || attr.name || "";
  const colonIdx = raw.lastIndexOf(":");
  const bare = colonIdx >= 0 ? raw.slice(colonIdx + 1) : raw;
  return bare.toLowerCase();
}

/**
 * Validates SVG href targets. Allows empty strings, internal #fragment refs,
 * and http:/https: URLs with a non-empty hostname. Rejects javascript:, vbscript:, data:,
 * control-character obfuscation, and protocol-relative // URLs.
 */
export function isSafeSvgHref(raw: string): boolean {
  const cleaned = raw.replace(CONTROL_CHAR_RE, "").trim();
  if (cleaned === "" || cleaned.startsWith("#")) {
    return true;
  }
  if (cleaned.startsWith("//")) {
    return false;
  }
  try {
    const parsed = new URL(cleaned);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function isFragmentOnlyHref(raw: string): boolean {
  const cleaned = raw.replace(CONTROL_CHAR_RE, "").trim();
  return cleaned === "" || cleaned.startsWith("#");
}

/**
 * Mutates an SVG DOM element tree in place to remove dangerous elements, inline event
 * handlers, unsafe href attributes (any namespace prefix), and unsafe style rules before export.
 */
export function sanitizeSvgElement(root: Element): void {
  const stack: Element[] = [root];

  while (stack.length > 0) {
    const current = stack.pop()!;
    const tag = normalizedTagName(current);
    const children = Array.from(current.children ?? []);

    for (const child of children) {
      if (DANGEROUS_SVG_TAGS.has(normalizedTagName(child))) {
        child.remove();
        continue;
      }
      stack.push(child);
    }

    const attrs = Array.from(current.attributes ?? []);
    for (const attr of attrs) {
      const fullName = attr.name.toLowerCase();
      const localName = normalizedAttrName(attr);
      if (fullName.startsWith("on") || localName.startsWith("on")) {
        current.removeAttribute(attr.name);
        continue;
      }
      if (localName === "href") {
        const safe = FRAGMENT_ONLY_HREF_TAGS.has(tag)
          ? isFragmentOnlyHref(attr.value)
          : isSafeSvgHref(attr.value);
        if (!safe) {
          current.removeAttribute(attr.name);
        }
        continue;
      }
      if (localName === "style" && UNSAFE_STYLE_RE.test(attr.value)) {
        current.removeAttribute(attr.name);
      }
    }
  }
}
