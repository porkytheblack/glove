/**
 * The repo map: a ranked outline of a directory within a token budget.
 *
 * Files are ranked by a PageRank over the import graph plus name-based
 * reference edges, personalised towards the session's focus set, so the
 * files the rest of the code leans on, and the ones near the current work,
 * come first. Each file shows its most used exported symbols.
 */
import { posix } from "node:path";
import type { CodeIndex } from "./code-index.js";
import type { ImportRow, SymbolRow } from "./db.js";

export interface MapOptions {
  /** Default 1000. A token is taken as four characters. */
  budgetTokens?: number;
  /** Files to rank higher: the session's focus set. */
  focus?: ReadonlyArray<string>;
  /** Bare import specifiers that name a directory in the project: workspace package names, a Go module path. */
  aliases?: ReadonlyMap<string, string>;
  /** Paths the caller may show. Others are left out of the map entirely. */
  visible?: (path: string) => boolean;
  /** How long to spend bringing the index up to date first. Default 3000 ms. */
  budgetMs?: number;
}

export interface MapResult {
  text: string;
  /** Files under the directory that the index knows. */
  files: number;
  /** Files listed with their symbols. */
  shown: number;
  /** The index was still filling. */
  partial: boolean;
}

const TS_EXTENSIONS = [".ts", ".tsx", ".d.ts", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

function tsCandidates(base: string): string[] {
  const stripped = base.replace(/\.(m|c)?jsx?$/, "");
  const out = [base];
  for (const ext of TS_EXTENSIONS) out.push(stripped + ext);
  for (const ext of TS_EXTENSIONS) out.push(`${stripped}/index${ext}`);
  return out;
}

/**
 * The project files an import refers to. Name-based and best effort: a
 * path alias from tsconfig, say, is not followed.
 */
export function resolveImport(from: string, row: Pick<ImportRow, "source">, files: ReadonlySet<string>, aliases: ReadonlyMap<string, string> = new Map(), byDir?: ReadonlyMap<string, string[]>): string[] {
  const source = row.source;
  const first = (candidates: string[]) => {
    const hit = candidates.find((candidate) => files.has(candidate));
    return hit ? [hit] : [];
  };
  const dir = posix.dirname(from);
  if (/\.(m|c)?(t|j)sx?$/.test(from)) {
    if (source.startsWith(".")) return first(tsCandidates(posix.normalize(posix.join(dir, source))));
    for (const [name, target] of aliases) {
      if (source !== name && !source.startsWith(`${name}/`)) continue;
      const sub = source.slice(name.length).replace(/^\//, "");
      const base = (path: string) => (target === "." ? path : posix.join(target, path));
      return sub
        ? first([...tsCandidates(base(`src/${sub}`)), ...tsCandidates(base(sub))])
        : first([...tsCandidates(base("src/index")), ...tsCandidates(base("index")), ...tsCandidates(base("src/main"))]);
    }
    return [];
  }
  if (from.endsWith(".py") || from.endsWith(".pyi")) {
    const dots = /^\.*/.exec(source)![0].length;
    const parts = source.slice(dots).split(".").filter(Boolean);
    const bases: string[] = [];
    if (dots) {
      let up = dir;
      for (let i = 1; i < dots; i++) up = posix.dirname(up);
      bases.push(up === "." ? parts.join("/") : posix.join(up, ...parts));
    } else {
      bases.push(parts.join("/"), posix.join("src", ...parts), posix.join(dir, ...parts));
    }
    return first(bases.flatMap((base) => [`${base}.py`, `${base}/__init__.py`, `${base}.pyi`]).map((path) => posix.normalize(path)));
  }
  if (from.endsWith(".go")) {
    for (const [name, target] of aliases) {
      if (source !== name && !source.startsWith(`${name}/`)) continue;
      const sub = source.slice(name.length).replace(/^\//, "");
      const pkgDir = posix.normalize(target === "." ? sub || "." : posix.join(target, sub));
      return (byDir?.get(pkgDir) ?? []).filter((file) => file.endsWith(".go") && !file.endsWith("_test.go"));
    }
    return [];
  }
  if (from.endsWith(".rs")) {
    const at = from.lastIndexOf("src/");
    if (at < 0) return [];
    const crateSrc = from.slice(0, at + 3);
    const path = source.replace(/\{.*$/, "").split("::").filter(Boolean);
    let base: string[];
    if (path[0] === "crate") base = path.slice(1);
    else if (path[0] === "super" || path[0] === "self") {
      const moduleDir = posix.relative(crateSrc, dir).split("/").filter(Boolean);
      base = [...(path[0] === "super" ? moduleDir.slice(0, -1) : moduleDir), ...path.slice(1)];
    } else return [];
    // `crate::a::b::Thing` may be the module a/b or the item Thing in it: try the longest module path first.
    for (let length = base.length; length > 0; length--) {
      const module = posix.join(crateSrc, ...base.slice(0, length));
      const hit = first([`${module}.rs`, `${module}/mod.rs`]);
      if (hit.length) return hit;
    }
    return [];
  }
  return [];
}

/** PageRank with a personalisation vector. Dangling rank is spread by the same vector. */
export function pageRank(nodes: ReadonlyArray<string>, edges: ReadonlyArray<{ from: string; to: string; weight: number }>, personal: ReadonlyMap<string, number>, iterations = 30, damping = 0.85): Map<string, number> {
  const index = new Map(nodes.map((node, i) => [node, i]));
  const n = nodes.length;
  if (!n) return new Map();
  const out: Array<Array<{ to: number; weight: number }>> = nodes.map(() => []);
  const outWeight = new Float64Array(n);
  for (const edge of edges) {
    const from = index.get(edge.from);
    const to = index.get(edge.to);
    if (from === undefined || to === undefined || from === to || edge.weight <= 0) continue;
    out[from]!.push({ to, weight: edge.weight });
    outWeight[from]! += edge.weight;
  }
  const p = new Float64Array(n);
  let total = 0;
  for (let i = 0; i < n; i++) { p[i] = personal.get(nodes[i]!) ?? 1; total += p[i]!; }
  for (let i = 0; i < n; i++) p[i]! /= total;
  let rank = Float64Array.from(p);
  for (let iteration = 0; iteration < iterations; iteration++) {
    const next = new Float64Array(n);
    let dangling = 0;
    for (let i = 0; i < n; i++) {
      if (!outWeight[i]) { dangling += rank[i]!; continue; }
      for (const edge of out[i]!) next[edge.to]! += damping * rank[i]! * edge.weight / outWeight[i]!;
    }
    for (let i = 0; i < n; i++) next[i]! += (1 - damping + damping * dangling) * p[i]!;
    rank = next;
  }
  return new Map(nodes.map((node, i) => [node, rank[i]!]));
}

function inside(dir: string, path: string): boolean {
  return dir === "." || dir === "" || path === dir || path.startsWith(`${dir}/`);
}

const tokens = (text: string) => Math.ceil(text.length / 4);

function symbolLine(symbol: SymbolRow, depth: number): string {
  const signature = symbol.signature.length > 90 ? `${symbol.signature.slice(0, 89)}…` : symbol.signature;
  return `${"  ".repeat(depth)}${signature} :${symbol.line}`;
}

/** The symbols worth showing for one file, most used first, members under their class. */
function pick(symbols: ReadonlyArray<SymbolRow>, usage: ReadonlyMap<string, number>, limit: number): Array<{ symbol: SymbolRow; depth: number }> {
  const top = symbols.filter((symbol) => !symbol.container);
  const exported = top.filter((symbol) => symbol.exported);
  const chosen = (exported.length ? exported : top)
    .map((symbol, order) => ({ symbol, order, uses: usage.get(`${symbol.path}\u0000${symbol.name}`) ?? 0 }))
    .sort((a, b) => b.uses - a.uses || a.order - b.order)
    .slice(0, limit)
    .sort((a, b) => a.symbol.line - b.symbol.line);
  const lines: Array<{ symbol: SymbolRow; depth: number }> = [];
  for (const { symbol } of chosen) {
    lines.push({ symbol, depth: 1 });
    if (/class|interface|struct|trait/.test(symbol.kind)) {
      const members = symbols.filter((member) => member.container === symbol.name && member.kind === "method" && (member.exported || !symbol.exported) && member.name !== "constructor");
      for (const member of members.slice(0, 5)) lines.push({ symbol: member, depth: 2 });
      if (members.length > 5) lines.push({ symbol: { ...symbol, signature: `… ${members.length - 5} more methods`, line: symbol.line }, depth: 2 });
    }
  }
  return lines;
}

interface Graph {
  generation: number;
  aliases: string;
  edges: Array<{ from: string; to: string; weight: number; import: boolean }>;
}

const graphs = new WeakMap<CodeIndex, Graph>();

/** The file graph: resolved imports and name-based reference edges, recomputed only when the index changed. */
function graphOf(index: CodeIndex, aliases: ReadonlyMap<string, string> = new Map()): Graph {
  const key = JSON.stringify([...aliases]);
  const cached = graphs.get(index);
  if (cached && cached.generation === index.generation && cached.aliases === key) return cached;
  const db = index.databaseNow();
  const all = db.files().map((row) => row.path);
  const files = new Set(all);
  const byDir = new Map<string, string[]>();
  for (const file of all) {
    const parent = posix.dirname(file);
    byDir.set(parent, [...(byDir.get(parent) ?? []), file]);
  }
  const edges: Graph["edges"] = [];
  const seen = new Set<string>();
  for (const row of db.importsAll()) {
    for (const target of resolveImport(row.path, row, files, aliases, byDir)) {
      // Two imports of one file (a type import and a value import) are one dependency.
      const id = `${row.path}\u0000${target}`;
      if (seen.has(id)) continue;
      seen.add(id);
      edges.push({ from: row.path, to: target, weight: 1, import: true });
    }
  }
  for (const edge of db.referenceEdges()) edges.push({ ...edge, weight: 0.5 * Math.log2(1 + edge.weight), import: false });
  const graph = { generation: index.generation, aliases: key, edges };
  graphs.set(index, graph);
  return graph;
}

/** A ranked outline of `dir` (relative to the root) within a token budget. */
export async function repoMap(index: CodeIndex, dir: string, options: MapOptions = {}): Promise<MapResult> {
  const budget = Math.max(100, options.budgetTokens ?? 1000);
  const status = await index.refresh(options.budgetMs ?? 3000);
  const db = await index.database();
  const visible = options.visible ?? (() => true);
  const all = db.files().map((row) => row.path).filter(visible).sort();
  const files = new Set(all);
  const graph = graphOf(index, options.aliases);
  const edges = graph.edges.filter((edge) => files.has(edge.from) && files.has(edge.to));
  const importedBy = new Map<string, number>();
  for (const edge of edges) if (edge.import) importedBy.set(edge.to, (importedBy.get(edge.to) ?? 0) + 1);

  const focus = (options.focus ?? []).filter((path) => files.has(path));
  const personal = new Map<string, number>();
  if (focus.length) {
    // Focused files and their neighbours carry most of the teleport mass, so rank flows from where the work is.
    const boost = all.length / focus.length;
    for (const path of focus) personal.set(path, 1 + boost);
    for (const edge of edges) {
      if (focus.includes(edge.from) && !focus.includes(edge.to)) personal.set(edge.to, Math.max(personal.get(edge.to) ?? 1, 1 + boost / 4));
      if (focus.includes(edge.to) && !focus.includes(edge.from)) personal.set(edge.from, Math.max(personal.get(edge.from) ?? 1, 1 + boost / 4));
    }
  }
  const rank = pageRank(all, edges, personal);
  // The focused files themselves lead: they are where the work is, and rank flows from them to what they use.
  const score = (path: string) => (rank.get(path) ?? 0) + (focus.includes(path) ? 1 : 0);
  const candidates = all.filter((path) => inside(dir, path))
    .sort((a, b) => score(b) - score(a) || a.localeCompare(b));

  const head = `<repo-map dir="${dir}" files="${candidates.length}"${status.complete ? "" : ` index="${status.indexed}/${status.files} files, still filling"`}>`;
  const tail = "</repo-map>";
  let used = tokens(head) + tokens(tail) + 20;
  const blocks: string[] = [];
  const left: string[] = [];
  const usage = db.usage(candidates.slice(0, 80));
  for (const path of candidates) {
    if (used >= budget) { left.push(path); continue; }
    const users = importedBy.get(path) ?? 0;
    const title = `${path}${users ? `  (imported by ${users})` : ""}${focus.includes(path) ? "  [focus]" : ""}`;
    const lines = pick(db.symbolsIn(path), usage, 8);
    // A barrel file has no symbols of its own: say what it passes on.
    const reexports = lines.length ? [] : db.importsIn(path).filter((row) => row.reexport).map((row) => row.source);
    if (reexports.length) lines.push({ symbol: { path, name: "", kind: "module", line: 1, endLine: 1, exported: false, shape: "", signature: `re-exports ${[...new Set(reexports)].slice(0, 6).join(", ")}` }, depth: 1 });
    let block = [title, ...lines.map((line) => symbolLine(line.symbol, line.depth))].join("\n");
    // Shrink a file's entry to fit, down to its name alone.
    let keep = lines.length;
    while (keep > 0 && used + tokens(block) > budget) {
      keep = Math.floor(keep / 2);
      block = [title, ...lines.slice(0, keep).map((line) => symbolLine(line.symbol, line.depth))].join("\n");
    }
    if (used + tokens(block) > budget) { left.push(path); continue; }
    blocks.push(block);
    used += tokens(block) + 1;
  }
  let text = blocks.join("\n");
  if (left.length) {
    const names: string[] = [];
    let room = Math.max(0, (budget - used) * 4 - 40);
    for (const path of left) {
      const short = inside(dir, path) && dir !== "." ? path.slice(dir.length + 1) : path;
      if (short.length + 2 > room) break;
      names.push(short);
      room -= short.length + 2;
    }
    text += `\n(${left.length} more file${left.length === 1 ? "" : "s"}${names.length ? `: ${names.join(", ")}${names.length < left.length ? ", …" : ""}` : ""}; raise budgetTokens or map a subdirectory)`;
  }
  if (!candidates.length) text = status.complete ? "No indexed source files here." : "No indexed source files here yet; the index is still filling.";
  return { text: `${head}\n${text}\n${tail}`, files: candidates.length, shown: blocks.length, partial: !status.complete };
}
