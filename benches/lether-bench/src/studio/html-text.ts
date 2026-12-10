/**
 * HTML to plain Markdown-ish text, for turning fetched web pages into
 * sources an agent can read.
 *
 * A real tokenizer rather than a tag regex: attribute values are read as
 * quoted strings, so a `>` or a `style="…"` inside one never leaks into the
 * text, and the content of script, style and template elements is dropped
 * whole. Page builders (Framer, Next.js) render the same block several
 * times for breakpoints and hover states; repeated lines are collapsed.
 */

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
/** Elements whose content is not text for a reader. */
const DROPPED = new Set(["script", "style", "template", "noscript", "textarea", "head", "iframe", "object", "canvas", "video", "audio", "select", "defs", "clippath", "mask", "lineargradient", "radialgradient", "filter", "symbol"]);
/** Raw text elements: the tokenizer must not look for tags inside them. */
const RAW = new Set(["script", "style", "textarea", "title", "xmp"]);
const BLOCK = new Set([
  "address", "article", "aside", "blockquote", "body", "dd", "details", "dialog", "div", "dl", "dt", "fieldset", "figcaption", "figure",
  "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "hr", "html", "li", "main", "nav", "ol", "p", "pre", "section",
  "summary", "table", "tbody", "thead", "tfoot", "tr", "ul", "svg", "text", "g", "caption", "br", "button", "label",
]);
const CELL = new Set(["td", "th"]);

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ensp: " ", emsp: " ", thinsp: " ", mdash: "—", ndash: "–", hellip: "…",
  rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", sbquo: "‚", bdquo: "„", copy: "©", reg: "®", trade: "™", times: "×", divide: "÷",
  middot: "·", bull: "•", laquo: "«", raquo: "»", deg: "°", plusmn: "±", frac12: "½", frac14: "¼", frac34: "¾", euro: "€", pound: "£",
  yen: "¥", cent: "¢", sect: "§", para: "¶", minus: "−", le: "≤", ge: "≥", ne: "≠", asymp: "≈", rarr: "→", larr: "←", uarr: "↑", darr: "↓",
  shy: "", zwj: "", zwnj: "", lrm: "", rlm: "", eacute: "é", egrave: "è", aacute: "á", agrave: "à", ouml: "ö", uuml: "ü", auml: "ä",
  ccedil: "ç", ntilde: "ñ", iacute: "í", oacute: "ó", uacute: "ú", szlig: "ß", percnt: "%", dollar: "$", num: "#", excl: "!", quest: "?",
  colon: ":", semi: ";", comma: ",", period: ".", sol: "/", lpar: "(", rpar: ")", plus: "+", equals: "=", lowbar: "_", ast: "*",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);?/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return whole;
      try {
        return String.fromCodePoint(code);
      } catch {
        return whole;
      }
    }
    const named = NAMED[body.toLowerCase()] ?? NAMED[body];
    // Only a terminated entity of an unknown name stays as written.
    return named ?? whole;
  });
}

interface Tag {
  name: string;
  closing: boolean;
  selfClosing: boolean;
  attrs: Record<string, string>;
}

type Token = { kind: "text"; text: string } | ({ kind: "tag" } & Tag);

/** Read one tag starting at `<`; returns the tag and the index after it, or undefined when `<` does not start a tag. */
function readTag(html: string, at: number): { tag: Tag; end: number } | undefined {
  let i = at + 1;
  const closing = html[i] === "/";
  if (closing) i++;
  const nameMatch = /^[A-Za-z][A-Za-z0-9:-]*/.exec(html.slice(i, i + 64));
  if (!nameMatch) return undefined;
  const name = nameMatch[0].toLowerCase();
  i += nameMatch[0].length;
  const attrs: Record<string, string> = {};
  let selfClosing = false;
  while (i < html.length) {
    const c = html[i]!;
    if (c === ">") { i++; break; }
    if (c === "/" && html[i + 1] === ">") { selfClosing = true; i += 2; break; }
    if (/\s|\//.test(c)) { i++; continue; }
    let j = i;
    while (j < html.length && !/[\s=/>]/.test(html[j]!)) j++;
    const attr = html.slice(i, j).toLowerCase();
    i = j;
    while (i < html.length && /\s/.test(html[i]!)) i++;
    if (html[i] === "=") {
      i++;
      while (i < html.length && /\s/.test(html[i]!)) i++;
      const quote = html[i];
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, i + 1);
        const stop = close === -1 ? html.length : close;
        attrs[attr] = html.slice(i + 1, stop);
        i = stop + 1;
      } else {
        let k = i;
        while (k < html.length && !/[\s>]/.test(html[k]!)) k++;
        attrs[attr] = html.slice(i, k);
        i = k;
      }
    } else if (attr) {
      attrs[attr] = "";
    }
  }
  return { tag: { name, closing, selfClosing, attrs }, end: i };
}

export function tokenize(html: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let textStart = 0;
  const flushText = (to: number) => {
    if (to > textStart) tokens.push({ kind: "text", text: html.slice(textStart, to) });
  };
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt === -1) break;
    if (html.startsWith("<!--", lt)) {
      flushText(lt);
      const close = html.indexOf("-->", lt + 4);
      i = textStart = close === -1 ? html.length : close + 3;
      continue;
    }
    if (html[lt + 1] === "!" || html[lt + 1] === "?") {
      flushText(lt);
      const close = html.indexOf(">", lt);
      i = textStart = close === -1 ? html.length : close + 1;
      continue;
    }
    const read = readTag(html, lt);
    if (!read) { i = lt + 1; continue; }
    flushText(lt);
    tokens.push({ kind: "tag", ...read.tag });
    i = textStart = read.end;
    if (!read.tag.closing && !read.tag.selfClosing && RAW.has(read.tag.name)) {
      const close = html.toLowerCase().indexOf(`</${read.tag.name}`, i);
      const stop = close === -1 ? html.length : close;
      if (read.tag.name === "title") tokens.push({ kind: "text", text: html.slice(i, stop) });
      i = textStart = stop;
    }
  }
  flushText(html.length);
  return tokens;
}

export interface HtmlTextOptions {
  /** Drop a line that repeats an earlier line of at least this many characters (default 40). */
  dedupeMin?: number;
}

/** The readable text of an HTML document, one block per line, headings as `#`, list items as `- `. */
export function htmlToText(html: string, options: HtmlTextOptions = {}): string {
  const tokens = tokenize(html);
  const lines: string[] = [];
  let buffer = "";
  let prefix = "";
  let skipDepth = 0;
  const skipStack: string[] = [];
  let title = "";
  let inTitle = false;
  const flush = () => {
    const text = buffer.replace(/\s+/g, " ").trim();
    if (text) {
      if (prefix.startsWith("#") && lines.length && lines[lines.length - 1] !== "") lines.push("");
      lines.push(`${prefix}${text}`);
      if (prefix.startsWith("#")) lines.push("");
    }
    buffer = "";
    prefix = "";
  };
  for (const token of tokens) {
    if (token.kind === "text") {
      if (inTitle) { title += token.text; continue; }
      if (skipDepth === 0) buffer += decodeEntities(token.text);
      continue;
    }
    const { name } = token;
    if (name === "title") { inTitle = !token.closing; continue; }
    const hidden = !token.closing && ("hidden" in token.attrs || /display\s*:\s*none/i.test(token.attrs.style ?? ""));
    if (skipDepth > 0) {
      if (!token.closing && !token.selfClosing && !VOID.has(name) && skipStack.length && name === skipStack[skipStack.length - 1]) skipDepth++;
      else if (token.closing && name === skipStack[skipStack.length - 1]) {
        skipDepth--;
        if (skipDepth === 0) skipStack.pop();
      }
      continue;
    }
    if (!token.closing && !token.selfClosing && !VOID.has(name) && (DROPPED.has(name) || hidden)) {
      skipStack.push(name);
      skipDepth = 1;
      continue;
    }
    if (name === "img" && !token.closing) {
      const alt = decodeEntities(token.attrs.alt ?? "").trim();
      if (alt) buffer += ` [image: ${alt}] `;
      continue;
    }
    if (CELL.has(name)) {
      if (!token.closing) buffer += " | ";
      continue;
    }
    if (BLOCK.has(name)) {
      flush();
      if (!token.closing) {
        const heading = /^h([1-6])$/.exec(name);
        if (heading) prefix = `${"#".repeat(Number(heading[1]))} `;
        else if (name === "li") prefix = "- ";
      }
      continue;
    }
  }
  flush();
  const dedupeMin = options.dedupeMin ?? 40;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    const prev = out[out.length - 1];
    if (line === "" && (prev === "" || prev === undefined)) continue;
    if (line !== "" && line === prev) continue;
    // Also a line that repeats the one before the blank line after a heading.
    if (line !== "" && prev === "" && out[out.length - 2] === line) continue;
    if (line.length >= dedupeMin) {
      if (seen.has(line)) continue;
      seen.add(line);
    }
    out.push(line);
  }
  while (out.length && out[out.length - 1] === "") out.pop();
  const heading = title.replace(/\s+/g, " ").trim();
  return `${heading ? `Title: ${decodeEntities(heading)}\n\n` : ""}${out.join("\n")}\n`;
}
