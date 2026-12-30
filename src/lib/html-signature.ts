// Allowlist HTML sanitizer for signatures and vacation replies, shared by the server (on save) and
// the browser (the settings editor's HTML view, the composer). Plain string work, no DOM, so both
// sides keep exactly the same markup. Signatures from generators are tables with inline styles and
// https images: those survive; scripts, event handlers, forms, url() in styles and every other
// attribute are dropped.

const ALLOWED_TAGS = new Set([
  "a", "b", "strong", "i", "em", "u", "s", "br", "p", "div", "span", "ul", "ol", "li", "blockquote", "hr", "img",
  "table", "thead", "tbody", "tfoot", "tr", "td", "th", "h1", "h2", "h3", "h4", "small", "sub", "sup", "font", "center",
]);
const VOID_TAGS = new Set(["br", "hr", "img"]);
const TABLE_TAGS = new Set(["table", "thead", "tbody", "tfoot", "tr", "td", "th"]);
const TABLE_ATTRS = new Set(["width", "height", "align", "valign", "bgcolor", "border", "cellpadding", "cellspacing", "colspan", "rowspan"]);
const STYLE_PROPS = new Set([
  "color", "background", "background-color", "font", "font-family", "font-size", "font-weight", "font-style", "line-height",
  "letter-spacing", "text-align", "text-decoration", "text-transform", "vertical-align", "white-space", "width", "height",
  "max-width", "min-width", "max-height", "padding", "padding-top", "padding-right", "padding-bottom", "padding-left",
  "margin", "margin-top", "margin-right", "margin-bottom", "margin-left", "border", "border-top", "border-right",
  "border-bottom", "border-left", "border-color", "border-width", "border-style", "border-radius", "border-collapse",
  "border-spacing", "display",
]);

const escapeText = (s: string) => s.replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (s: string) => s.replace(/&(?![a-zA-Z#0-9]+;)/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const decode = (s: string) =>
  s
    .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);?/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&(colon|lpar|rpar|bsol|amp);/gi, (_, n: string) => ({ colon: ":", lpar: "(", rpar: ")", bsol: "\\", amp: "&" })[n.toLowerCase()] ?? "");

function safeUrl(url: string, tag: string): string | null {
  const u = decode(url).trim();
  if (tag === "a" && /^(https?:|mailto:|tel:)/i.test(u)) return u;
  if (tag === "img" && /^https:/i.test(u)) return u;
  return null;
}

/** Only known properties, with values that can't load anything or run code. */
function safeStyle(raw: string): string {
  const out: string[] = [];
  for (const decl of decode(raw).split(";")) {
    const i = decl.indexOf(":");
    if (i < 0) continue;
    const prop = decl.slice(0, i).trim().toLowerCase();
    const value = decl.slice(i + 1).trim();
    if (!STYLE_PROPS.has(prop) || !value || value.length > 200) continue;
    if (/url\s*\(|expression|javascript:|@import|[\\<>{}]|\/\*/i.test(value)) continue;
    if (prop === "display" && !/^(block|inline|inline-block|table|table-cell|table-row|none)$/i.test(value)) continue;
    out.push(`${prop}: ${value}`);
  }
  return out.join("; ");
}

export function sanitizeHtml(input: string): string {
  const src = input
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|iframe|object|embed|template|noscript|svg|math|title|head|form|textarea|select)\b[\s\S]*?<\/\1\s*>/gi, "");
  const out: string[] = [];
  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b([^<>]*)>/g;
  let last = 0;
  for (let m = tagRe.exec(src); m; m = tagRe.exec(src)) {
    out.push(escapeText(src.slice(last, m.index)));
    last = tagRe.lastIndex;
    const [, closing, rawName, rawAttrs] = m;
    const tag = rawName.toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) continue;
    if (closing) {
      if (!VOID_TAGS.has(tag)) out.push(`</${tag}>`);
      continue;
    }
    const attrs: string[] = [];
    const attrRe = /([a-zA-Z_:][a-zA-Z0-9_:.-]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
    for (let a = attrRe.exec(rawAttrs); a; a = attrRe.exec(rawAttrs)) {
      const name = a[1].toLowerCase();
      const value = a[3] ?? a[4] ?? a[5] ?? "";
      if ((tag === "a" && name === "href") || (tag === "img" && name === "src")) {
        const url = safeUrl(value, tag);
        if (url) attrs.push(`${name}="${escapeAttr(url)}"`);
      } else if (name === "style") {
        const style = safeStyle(value);
        if (style) attrs.push(`style="${escapeAttr(style)}"`);
      } else if (tag === "img" && (name === "alt" || name === "width" || name === "height")) {
        attrs.push(`${name}="${escapeAttr(value.slice(0, 200))}"`);
      } else if (TABLE_TAGS.has(tag) && TABLE_ATTRS.has(name) && /^[#\w%.\s-]{1,40}$/.test(value)) {
        attrs.push(`${name}="${escapeAttr(value)}"`);
      } else if (tag === "font" && (name === "color" || name === "face" || name === "size") && /^[#\w\s,'-]{1,80}$/.test(value)) {
        attrs.push(`${name}="${escapeAttr(value)}"`);
      } else if ((tag === "p" || tag === "div") && name === "align" && /^(left|right|center|justify)$/i.test(value)) {
        attrs.push(`align="${value.toLowerCase()}"`);
      }
    }
    if (tag === "a") attrs.push('target="_blank"', 'rel="noopener noreferrer"');
    out.push(`<${tag}${attrs.length ? " " + attrs.join(" ") : ""}>`);
  }
  out.push(escapeText(src.slice(last)));
  return out.join("");
}
