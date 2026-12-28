// Drawing Markdown that a stranger may have written.
//
// Everything is escaped and only the tags below are ever written, so HTML in
// it stays text. Links go to `https` addresses and show their site. A picture
// is given as its description: only the host decides which pictures load.

import { httpsAddress } from "../address";
import { escape, Html } from "./html";

/** Quotes and lists inside each other. What goes deeper is drawn as plain text. */
const DEEPEST = 8;
const MOST_OPEN = 100;
const LONGEST_LABEL = 1_000;

export function markdown(text: string): Html {
  return new Html(blocks(text.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n"), 0));
}

/** A link to another site, which says where it goes unless its words begin with exactly that. */
export function link(url: URL, words: string, drawn = escape(words)): string {
  const site = url.host.replace(/^www\./, "");
  const says = words.trim().toLowerCase().replace(/^https:\/\//, "").replace(/^www\./, "");
  const names = says === site || says.startsWith(`${site}/`) ? "" : ` <span class="site">${escape(site)}</span>`;
  return `<a href="${escape(url.href)}" target="_blank" rel="noopener noreferrer nofollow">${drawn}${names}</a>`;
}

// ─── Blocks ───────────────────────────────────────────────────────────────────

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})(?:\s+|$)(.*)$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}> ?/;
const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])( +|$)/;
const COLUMNS = /^ {0,3}\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

function blocks(lines: ReadonlyArray<string>, depth: number): string {
  let out = "";
  let at = 0;
  while (at < lines.length) {
    const line = lines[at]!;
    const heading = HEADING.exec(line);
    const fence = FENCE.exec(line)?.[1];
    const item = depth < DEEPEST ? ITEM.exec(line) : null;
    if (!line.trim()) at++;
    else if (fence) {
      const end = find(lines, at + 1, (one) => one.trim().startsWith(fence) && !one.trim().replaceAll(fence[0]!, ""));
      out += `<pre><code>${escape(lines.slice(at + 1, end).join("\n"))}</code></pre>`;
      at = end + 1;
    } else if (heading) {
      const level = Math.min(heading[1]!.length + 2, 6);
      out += `<h${level}>${inline(heading[2]!.replace(/\s+#+\s*$/, ""))}</h${level}>`;
      at++;
    } else if (RULE.test(line)) {
      out += "<hr>";
      at++;
    } else if (depth < DEEPEST && QUOTE.test(line)) {
      const quoted: string[] = [];
      while (at < lines.length && lines[at]!.trim() && (QUOTE.test(lines[at]!) || !startsBlock(lines[at]!))) quoted.push(lines[at++]!.replace(QUOTE, ""));
      out += `<blockquote>${blocks(quoted, depth + 1)}</blockquote>`;
    } else if (item) {
      const [list, next] = listAt(lines, at, depth);
      out += list;
      at = next;
    } else if (line.includes("|") && COLUMNS.test(lines[at + 1] ?? "") && cells(lines[at + 1]!).length === cells(line).length) {
      const [table, next] = tableAt(lines, at);
      out += table;
      at = next;
    } else {
      const words = [line];
      while (++at < lines.length && lines[at]!.trim() && !startsBlock(lines[at]!)) words.push(lines[at]!);
      out += `<p>${inline(words.map((one) => one.replace(/^\s+/, "")).join("\n").trimEnd())}</p>`;
    }
  }
  return out;
}

/** The first line from here on that this holds for, or the end. */
function find(lines: ReadonlyArray<string>, from: number, holds: (line: string) => boolean): number {
  let at = from;
  while (at < lines.length && !holds(lines[at]!)) at++;
  return at;
}

const startsBlock = (line: string): boolean => FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || (ITEM.test(line) && !/^ {0,3}(?!1[.)])\d/.test(line) && !/^ {0,3}\S+\s*$/.test(line));

function listAt(lines: ReadonlyArray<string>, from: number, depth: number): [string, number] {
  const marker = ITEM.exec(lines[from]!)![2]!;
  const kind = marker.at(-1)!;
  const numbered = /\d/.test(marker);
  const items: Array<{ lines: string[]; loose: boolean }> = [];
  let at = from;
  while (at < lines.length) {
    const found = ITEM.exec(lines[at]!);
    if (!found || found[2]!.at(-1) !== kind || RULE.test(lines[at]!)) break;
    // Text further in than this belongs to the item.
    const inner = found[0].length - (found[3]!.length > 4 ? found[3]!.length - 1 : 0) + (found[3] ? 0 : 1);
    const own = [lines[at]!.slice(inner)];
    at++;
    let loose = false;
    while (at < lines.length) {
      const line = lines[at]!;
      if (!line.trim()) {
        const next = find(lines, at, (one) => one.trim() !== "");
        const after = lines[next];
        if (after === undefined || (indentOf(after) < inner && !ITEM.test(after))) break;
        loose = true;
        if (indentOf(after) >= inner) own.push("");
        at = next;
        if (indentOf(after) < inner) break;
      } else if (indentOf(line) >= inner) own.push(lines[at++]!.slice(inner));
      else if (ITEM.test(line) || startsBlock(line) || !own.at(-1)!.trim()) break;
      else own.push(lines[at++]!.trimStart());
    }
    items.push({ lines: own, loose });
  }
  const loose = items.some((one) => one.loose);
  const drawn = items.map((one) => {
    const content = blocks(one.lines, depth + 1);
    return `<li>${loose ? content : content.replace(/^<p>([\s\S]*?)<\/p>/, "$1")}</li>`;
  }).join("");
  const start = numbered && marker.slice(0, -1) !== "1" ? ` start="${Number(marker.slice(0, -1))}"` : "";
  return [numbered ? `<ol${start}>${drawn}</ol>` : `<ul>${drawn}</ul>`, at];
}

const indentOf = (line: string): number => line.length - line.trimStart().length;

function tableAt(lines: ReadonlyArray<string>, from: number): [string, number] {
  const head = cells(lines[from]!);
  const sides = cells(lines[from + 1]!).map((one) => one.startsWith(":") && one.endsWith(":") ? "center" : one.endsWith(":") ? "end" : undefined);
  const row = (tag: string, values: ReadonlyArray<string>) =>
    `<tr>${head.map((_, index) => `<${tag}${sides[index] ? ` class="${sides[index]}"` : ""}>${inline(values[index] ?? "")}</${tag}>`).join("")}</tr>`;
  let at = from + 2;
  let body = "";
  while (at < lines.length && lines[at]!.trim() && lines[at]!.includes("|")) body += row("td", cells(lines[at++]!));
  return [`<div class="table"><table><thead>${row("th", head)}</thead><tbody>${body}</tbody></table></div>`, at];
}

function cells(line: string): string[] {
  const inner = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  return inner.split(/(?<!\\)\|/).map((one) => one.trim().replaceAll("\\|", "|"));
}

// ─── Words ────────────────────────────────────────────────────────────────────

/** A run of `*`, `_` or `~` that may turn out to begin something. */
interface Opened {
  readonly char: string;
  readonly at: number;
  left: number;
  tags: string;
}

const PUNCTUATION = /[!-/:-@[-`{-~]/;

function inline(text: string, links = true): string {
  const out: string[] = [];
  const open: Opened[] = [];
  /** Lengths of runs of backticks that nothing after here closes. */
  const unclosed = new Set<number>();
  let plain = "";
  const put = (tags: string) => { out.push(escape(plain) + tags); plain = ""; };

  for (let at = 0; at < text.length;) {
    const char = text[at]!;
    const next = text[at + 1] ?? "";
    if (char === "\\" && next === "\n") { put("<br>"); at += 2; continue; }
    if (char === "\\" && PUNCTUATION.test(next)) { plain += next; at += 2; continue; }
    if (char === "\n") {
      if (plain.endsWith("  ")) { plain = plain.trimEnd(); put("<br>"); } else plain += "\n";
      at++;
      continue;
    }
    if (char === "`") {
      const length = runOf(text, at);
      const end = unclosed.has(length) ? -1 : closingRun(text, at + length, length);
      if (end < 0) { unclosed.add(length); plain += "`".repeat(length); at += length; continue; }
      const code = text.slice(at + length, end).replaceAll("\n", " ");
      put(`<code>${escape(/^ .* $/.test(code) && code.trim() ? code.slice(1, -1) : code)}</code>`);
      at = end + length;
      continue;
    }
    if (char === "[" || (char === "!" && next === "[")) {
      const found = linkAt(text, char === "[" ? at : at + 1);
      if (found) {
        const address = httpsAddress(found.url);
        if (char === "!") plain += found.label;
        else put(address && links ? link(address, found.label, inline(found.label, false)) : inline(found.label, false));
        at = found.end;
        continue;
      }
    }
    if (links && (char === "h" || char === "<") && !/\w/.test(text[at - 1] ?? "")) {
      const written = addressAt(text, at);
      if (written) { put(link(written.url, written.label)); at = written.end; continue; }
    }
    if (char === "*" || char === "_" || char === "~") {
      const length = runOf(text, at);
      const [before, after] = [text[at - 1] ?? " ", text[at + length] ?? " "];
      const [spaceBefore, spaceAfter] = [/\s/.test(before), /\s/.test(after)];
      const inWord = char === "_" && /[\p{L}\p{N}]/u.test(before) && /[\p{L}\p{N}]/u.test(after);
      let left = length;
      if (!spaceBefore && !inWord) left = close(out, open, char, left, put);
      if (left && !spaceAfter && !inWord && open.length < MOST_OPEN && (char !== "~" || left === 2)) {
        put("");
        open.push({ char, at: out.push(char.repeat(left)) - 1, left, tags: "" });
      } else plain += char.repeat(left);
      at += length;
      continue;
    }
    plain += char;
    at++;
  }
  put("");
  return out.join("");
}

/** End what this run ends. Returns how much of the run is left over. */
function close(out: string[], open: Opened[], char: string, length: number, put: (tags: string) => void): number {
  let left = length;
  while (left) {
    let index = open.length - 1;
    while (index >= 0 && open[index]!.char !== char) index--;
    if (index < 0) return left;
    const opened = open[index]!;
    const taken = left >= 2 && opened.left >= 2 ? 2 : 1;
    if (char === "~" && taken !== 2) return left;
    const tag = char === "~" ? "s" : taken === 2 ? "strong" : "em";
    put(`</${tag}>`);
    opened.left -= taken;
    opened.tags = `<${tag}>${opened.tags}`;
    out[opened.at] = char.repeat(opened.left) + opened.tags;
    // Whatever was opened after it and never closed is only text.
    open.length = opened.left ? index + 1 : index;
    left -= taken;
  }
  return left;
}

function runOf(text: string, at: number): number {
  let end = at + 1;
  while (text[end] === text[at]) end++;
  return end - at;
}

function closingRun(text: string, from: number, length: number): number {
  for (let at = text.indexOf("`", from); at >= 0; at = text.indexOf("`", at)) {
    const run = runOf(text, at);
    if (run === length) return at;
    at += run;
  }
  return -1;
}

/** `[words](address "title")`, from its first bracket. */
function linkAt(text: string, from: number): { label: string; url: string; end: number } | undefined {
  let deep = 0;
  let end = from;
  for (; end < text.length && end - from < LONGEST_LABEL; end++) {
    if (text[end] === "\\") end++;
    else if (text[end] === "[") deep++;
    else if (text[end] === "]" && --deep === 0) break;
  }
  if (text[end] !== "]" || text[end + 1] !== "(") return undefined;
  TARGET.lastIndex = end + 1;
  const target = TARGET.exec(text);
  return target ? { label: text.slice(from + 1, end), url: target[1] ?? target[2] ?? "", end: TARGET.lastIndex } : undefined;
}

const TARGET = /\(\s{0,9}(?:<([^<>\n]{0,2000})>|((?:[^\s()]|\([^\s()]{0,200}\)){0,2000}))(?:\s{1,9}(?:"[^"]{0,300}"|'[^']{0,300}'))?\s{0,9}\)/y;

/** An address that stands in the text by itself. */
function addressAt(text: string, from: number): { url: URL; label: string; end: number } | undefined {
  BARE.lastIndex = from;
  const [whole, wrapped, bare] = BARE.exec(text) ?? [];
  if (!whole) return undefined;
  // What ends the sentence isn't part of the address.
  const label = wrapped ?? bare!.replace(/[.,;:!?'")\]]+$/, "");
  const url = httpsAddress(label);
  return url && { url, label, end: from + (wrapped === undefined ? label.length : whole.length) };
}

const BARE = /<(https:\/\/[^\s<>]{1,2000})>|(https:\/\/[^\s<>]{1,2000})/y;
