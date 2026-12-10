/**
 * The `code` tool: outline, definition, references, hover, diagnostics and
 * map, answered by a semantic provider when one supports the file and by the
 * structural index otherwise. A name-based answer says so.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { LetherTool, ToolOutput } from "../gateway.js";
import type { CallDescriptor } from "../permissions.js";
import type { Session } from "../session.js";
import type { LetherThread } from "../threads.js";
import { innermost, qualified } from "./code-index.js";
import type { AliasRow, SymbolRow } from "./db.js";
import { isIndexable } from "./parse.js";
import { resolveImport } from "./repo-map.js";
import type { CodeDiagnostic, CodePosition } from "./semantic.js";
import type { CodeService } from "./service.js";

const ok = (text: string): ToolOutput => ({ ok: true, text });
const fail = (text: string): ToolOutput => ({ ok: false, text });

const MAX_CHARS = 12_000;
const MAX_LOCATIONS = 100;
/** How long a semantic provider may take before the structural index answers instead. */
const SEMANTIC_TIMEOUT_MS = 20_000;

const OPS = ["outline", "definition", "references", "hover", "diagnostics", "map"] as const;

const schema = z.object({
  op: z.enum(OPS),
  path: z.string().optional().describe("A file for outline, diagnostics and as the position for definition, references and hover; a directory for map (default your working directory)."),
  line: z.number().int().min(1).optional().describe("Line of the position, from 1."),
  column: z.number().int().min(1).optional().describe("Column of the position, from 1. With `symbol` instead, the column is found on the line."),
  symbol: z.string().optional().describe("A name such as createRefund or RefundService.create. Enough on its own for a name-based answer."),
  paths: z.array(z.string()).max(20).optional().describe("Several files for diagnostics."),
  budgetTokens: z.number().int().min(200).max(8000).optional().describe("For map: how large the outline may be. Default 1000."),
});
export type CodeInput = z.infer<typeof schema>;

function bounded(text: string): string {
  if (text.length <= MAX_CHARS) return text;
  return `${text.slice(0, MAX_CHARS)}\n… ${text.length - MAX_CHARS} characters omitted; narrow the request (a path, a symbol with its container) to see the rest.`;
}

function words(text: string): string[] {
  return text.match(/[A-Za-z_$][\w$]*/g) ?? [];
}

/** The identifier at a column of a line, or the first one when the column is between words. */
function wordAt(lineText: string, column: number): string | undefined {
  const regex = /[A-Za-z_$][\w$]*/g;
  for (let match = regex.exec(lineText); match; match = regex.exec(lineText)) {
    if (column - 1 >= match.index && column - 1 <= match.index + match[0].length) return match[0];
  }
  return words(lineText)[0];
}

export function codeTool(session: Session, thread: LetherThread, service: CodeService): LetherTool<CodeInput> {
  const workbench = session.workbenchFor(thread);
  const { index } = service;

  const named = (input: CodeInput): string[] => [...(input.path !== undefined ? [input.path] : input.op === "map" ? ["."] : []), ...(input.paths ?? [])];
  const touched = (input: CodeInput): string[] => named(input).map((path) => workbench.relative(path));
  /** What the rules decide: each path, and where a link among them leads. */
  const decided = (input: CodeInput): string[] => [...new Set(named(input).flatMap((path) => workbench.decisionPaths(path)))];

  /** The read rules, and any rule written for `code` itself, decide what a result may show. */
  const decide = (paths: string[]) => {
    const policy = session.policyFor(thread);
    const call = (tool: string): CallDescriptor => ({ tool, kind: "read", paths });
    const asRead = policy.decide(call("read"));
    return asRead.decision === "allow" ? policy.decide(call("code")) : asRead;
  };
  const visibleCache = new Map<string, boolean>();
  const visible = (path: string) => {
    let seen = visibleCache.get(path);
    if (seen === undefined) { seen = decide([path]).decision === "allow"; visibleCache.set(path, seen); }
    return seen;
  };

  const lines = new Map<string, string[] | undefined>();
  const sourceLine = (path: string, line: number): string | undefined => {
    if (!lines.has(path)) {
      try { lines.set(path, readFileSync(join(workbench.root, path), "utf8").split("\n")); } catch { lines.set(path, undefined); }
    }
    const text = lines.get(path)?.[line - 1]?.trim();
    return text === undefined ? undefined : text.length > 160 ? `${text.slice(0, 159)}…` : text;
  };

  /** A provider's path as a root-relative one, or nothing when it lies outside the root. */
  const fromProvider = <T extends { path: string }>(items: ReadonlyArray<T>): T[] => items.flatMap((item) => {
    try { return [{ ...item, path: workbench.relative(item.path, ".") }]; } catch { return []; }
  });

  /** The symbol around a line, not counting one that starts there: a definition is labelled by its container. */
  const breadcrumb = async (path: string, line: number): Promise<string | undefined> => {
    if (!isIndexable(path)) return undefined;
    const symbols = await index.outline(path).catch(() => undefined);
    const around = symbols && innermost(symbols.filter((symbol) => symbol.line !== line), line);
    return around ? qualified(around) : undefined;
  };

  const renderLocations = async (locations: ReadonlyArray<{ path: string; line: number; preview?: string }>): Promise<{ text: string; hidden: number }> => {
    const shown: string[] = [];
    let hidden = 0;
    for (const location of locations) {
      if (!visible(location.path)) { hidden++; continue; }
      if (shown.length >= MAX_LOCATIONS) continue;
      const around = await breadcrumb(location.path, location.line);
      const preview = location.preview ?? sourceLine(location.path, location.line);
      shown.push(`${location.path}:${location.line}${around ? ` in ${around}` : ""}${preview ? `: ${preview}` : ""}`);
    }
    const visibleCount = locations.length - hidden;
    if (visibleCount > shown.length) shown.push(`… ${visibleCount - shown.length} more; narrow with a path or a qualified symbol.`);
    return { text: shown.join("\n"), hidden };
  };

  const withTimeout = (signal?: AbortSignal) => AbortSignal.any([AbortSignal.timeout(SEMANTIC_TIMEOUT_MS), ...(signal ? [signal] : [])]);

  /** A position for the semantic provider, when the input names one precisely enough. */
  const position = (path: string | undefined, input: CodeInput): CodePosition | undefined => {
    if (!path || input.line === undefined) return undefined;
    if (input.column !== undefined) return { path, line: input.line, column: input.column };
    const text = sourceLine(path, input.line);
    if (text === undefined) return undefined;
    const raw = lines.get(path)![input.line - 1]!;
    const bare = input.symbol?.split(".").pop();
    const at = bare ? new RegExp(`(?<![\\w$])${bare.replace(/\$/g, "\\$")}(?![\\w$])`).exec(raw)?.index : raw.search(/[A-Za-z_$]/);
    return at === undefined || at < 0 ? undefined : { path, line: input.line, column: at + 1 };
  };

  /** The name a structural answer is about. */
  const nameFor = (path: string | undefined, input: CodeInput): string | undefined => {
    if (input.symbol) return input.symbol;
    if (!path || input.line === undefined) return undefined;
    const text = sourceLine(path, input.line);
    if (text === undefined) return undefined;
    return wordAt(lines.get(path)![input.line - 1]!, input.column ?? 1);
  };

  // Read when asked, not when the tool is made: the provider may be attached after.
  const semanticFor = (path: string | undefined) => {
    const semantic = service.semantic;
    return semantic && path && semantic.supports(path) ? semantic : undefined;
  };

  const outline = async (path: string): Promise<ToolOutput> => {
    if (!isIndexable(path)) return fail(`${path} is not a source file the index reads (TypeScript, JavaScript, Python, Go, Rust). Use read for it.`);
    const symbols = await index.outline(path);
    if (!symbols) return fail(`${path} could not be parsed.`);
    const imports = await index.imports(path);
    sourceLine(path, 1);
    const total = lines.get(path)?.length ?? 0;
    const out = [`${path}: ${total} lines, ${symbols.length} symbols (structural outline)`];
    if (imports.length) {
      const sources = [...new Set(imports.map((row) => `${row.reexport ? "re-exports " : ""}${row.source}`))];
      out.push(`imports: ${sources.slice(0, 20).join(", ")}${sources.length > 20 ? `, +${sources.length - 20} more` : ""}`);
    }
    const depth = (symbol: SymbolRow) => (symbol.container ? symbol.container.split(".").length : 0);
    for (const symbol of symbols.slice(0, 300)) {
      const range = symbol.endLine > symbol.line ? `${symbol.line}-${symbol.endLine}` : `${symbol.line}`;
      out.push(`${"  ".repeat(depth(symbol))}${range}  ${symbol.signature}${symbol.exported && !symbol.container ? "  (exported)" : ""}`);
    }
    if (symbols.length > 300) out.push(`… ${symbols.length - 300} more symbols; read the file by range for the rest.`);
    const errors = await index.syntaxErrors(path);
    if (errors?.length) out.push(`${errors.length} syntax error${errors.length === 1 ? "" : "s"}, first at line ${errors[0]!.line}: ${errors[0]!.message}`);
    return ok(out.join("\n"));
  };

  /** Definitions by name, best guesses first: this file, files it imports, exported ones. */
  const structuralDefinitions = async (name: string, from: string | undefined) => {
    const { symbols, partial } = await index.definitions(name);
    const near = new Set<string>();
    if (from) {
      near.add(from);
      const db = await index.database();
      const files = new Set(db.files().map((row) => row.path));
      for (const row of await index.imports(from)) for (const target of resolveImport(from, row, files, await service.aliases())) near.add(target);
    }
    const score = (symbol: SymbolRow) => (symbol.path === from ? 0 : near.has(symbol.path) ? 1 : symbol.exported ? 2 : 3);
    return { symbols: symbols.filter((symbol) => visible(symbol.path)).sort((a, b) => score(a) - score(b)), hidden: symbols.filter((symbol) => !visible(symbol.path)).length, partial };
  };

  /**
   * Where an exported alias leads: `export { x as y } from "./m"` to `x` in
   * m, through `export { x } from` and `export *` barrels and `export
   * default`, a few hops at most. One line per hop, and the definitions found.
   */
  const followAlias = async (alias: AliasRow): Promise<{ hops: string[]; symbols: SymbolRow[] }> => {
    const db = await index.database();
    const files = new Set(db.files().map((row) => row.path));
    const pathAliases = await service.aliases();
    const hops: string[] = [];
    const symbols: SymbolRow[] = [];
    const seen = new Set<string>();
    const describe = (row: AliasRow) => `${row.path}:${row.line} exports ${row.target === "*" ? "the whole module" : row.target === "default" ? "the default export" : row.target} as ${row.name}${row.source ? ` from ${row.source}` : ""}.`;
    const walk = async (file: string, target: string, depth: number): Promise<void> => {
      if (!file || depth > 6 || seen.has(`${file}\u0000${target}`)) return;
      seen.add(`${file}\u0000${target}`);
      await index.ensure(file);
      const found = db.symbolsIn(file).filter((symbol) => symbol.name === target && !symbol.container);
      if (found.length) { symbols.push(...found); return; }
      for (const row of db.aliasesNamed(target, file)) {
        hops.push(describe(row));
        await walk(row.source ? resolveImport(file, { source: row.source }, files, pathAliases)[0] ?? "" : file, row.target, depth + 1);
      }
      // `export { x } from "./m"` and `export * from "./m"` pass the name on unchanged.
      for (const row of db.importsIn(file)) {
        if (!row.reexport || !(row.names.includes(target) || row.names.includes("*"))) continue;
        const next = resolveImport(file, row, files, pathAliases)[0];
        if (next) await walk(next, target, depth + 1);
      }
    };
    hops.push(describe(alias));
    const start = alias.source ? resolveImport(alias.path, { source: alias.source }, files, pathAliases)[0] : alias.path;
    if (!start) hops.push(`${alias.source} is not a file in this project, so where ${alias.target} is defined is not known here.`);
    else if (alias.target === "*") hops.push(`${alias.name} is the module ${start}; ask for its names with op=outline.`);
    else await walk(start, alias.target, 0);
    return { hops, symbols: symbols.filter((symbol) => visible(symbol.path)) };
  };

  /** The alias lines and definitions for a name some file exports as an alias, or undefined when none does. */
  const aliasAnswer = async (name: string): Promise<string | undefined> => {
    const bare = name.split(".").pop()!;
    const rows = (await index.database()).aliasesNamed(bare).filter((row) => visible(row.path));
    if (!rows.length) return undefined;
    const out: string[] = [];
    for (const row of rows.slice(0, 5)) {
      const { hops, symbols } = await followAlias(row);
      out.push(...hops);
      for (const symbol of symbols.slice(0, 10)) out.push(`  ${symbol.path}:${symbol.line} ${symbol.kind} ${qualified(symbol)}: ${symbol.signature}`);
    }
    return `${bare} is an exported alias:\n${out.join("\n")}`;
  };

  const partialNote = (partial: boolean) => (partial ? `\nThe index has seen ${index.status().indexed} of ${index.status().files} source files so far; more may exist.` : "");

  const definition = async (path: string | undefined, input: CodeInput, signal?: AbortSignal): Promise<ToolOutput> => {
    const provider = semanticFor(path);
    const at = position(path, input);
    let note = "";
    if (provider && at) {
      try {
        const found = await provider.definition(at, withTimeout(signal));
        if (found.length) {
          const { text, hidden } = await renderLocations(fromProvider(found));
          return ok(`Definition (from the language server):\n${text}${hidden ? `\n${hidden} hidden by permission rules.` : ""}`);
        }
        note = "The language server found no definition there; this answer is name-based.\n";
      } catch (cause) {
        if (signal?.aborted) throw cause;
        note = `The language server failed (${cause instanceof Error ? cause.message : String(cause)}); this answer is name-based.\n`;
      }
    }
    const name = nameFor(path, input);
    if (!name) return fail("Give `symbol` (a name), or `path` and `line` (and `column`) of a use of it.");
    const { symbols, hidden, partial } = await structuralDefinitions(name, path);
    const alias = await aliasAnswer(name);
    if (!symbols.length) {
      if (alias) return ok(`${note}Name-based (structural index, no type information). ${alias}${partialNote(partial)}`);
      return ok(`${note}No definition named ${name} in the structural index.${hidden ? ` (${hidden} hidden by permission rules.)` : ""}${partialNote(partial)}`);
    }
    const out = symbols.slice(0, 20).map((symbol) => `${symbol.path}:${symbol.line} ${symbol.kind} ${qualified(symbol)}: ${symbol.signature}`);
    if (symbols.length > 20) out.push(`… ${symbols.length - 20} more; qualify the name (Container.name).`);
    return ok(`${note}Name-based (structural index, no type information): ${symbols.length} definition${symbols.length === 1 ? "" : "s"} named ${name}. Any symbol spelled the same matches; check the import when it matters.\n${out.join("\n")}${hidden ? `\n${hidden} hidden by permission rules.` : ""}${alias ? `\n${alias}` : ""}${partialNote(partial)}`);
  };

  const references = async (path: string | undefined, input: CodeInput, signal?: AbortSignal): Promise<ToolOutput> => {
    const provider = semanticFor(path);
    const at = position(path, input);
    let note = "";
    if (provider && at) {
      try {
        const found = fromProvider(await provider.references(at, withTimeout(signal)));
        const files = new Set(found.map((location) => location.path)).size;
        const { text, hidden } = await renderLocations(found);
        return ok(`${found.length} reference${found.length === 1 ? "" : "s"} in ${files} file${files === 1 ? "" : "s"} (from the language server):\n${text}${hidden ? `\n${hidden} hidden by permission rules.` : ""}`);
      } catch (cause) {
        if (signal?.aborted) throw cause;
        note = `The language server failed (${cause instanceof Error ? cause.message : String(cause)}); this answer is name-based.\n`;
      }
    }
    const name = nameFor(path, input);
    if (!name) return fail("Give `symbol` (a name), or `path` and `line` (and `column`) of a use of it.");
    const bare = name.split(".").pop()!;
    const { refs, total, files, partial } = await index.references(bare, 2000);
    const { text, hidden } = await renderLocations(refs);
    const alias = await aliasAnswer(bare);
    const aliasNote = alias ? `\n${alias}\nMentions under the original name are not counted here: ask for references to it too.` : "";
    if (!total) return ok(`${note}No identifier named ${bare} in the indexed files.${aliasNote}${partialNote(partial)}`);
    return ok(`${note}Name-based (structural index, no type information): ${total} mention${total === 1 ? "" : "s"} of ${bare} in ${files} file${files === 1 ? "" : "s"}, the definitions included. Every identifier spelled ${bare} counts, whatever it refers to.\n${text}${hidden ? `\n${hidden} hidden by permission rules.` : ""}${aliasNote}${partialNote(partial)}`);
  };

  const hover = async (path: string | undefined, input: CodeInput, signal?: AbortSignal): Promise<ToolOutput> => {
    const provider = semanticFor(path);
    const at = position(path, input);
    let note = "";
    if (provider && at) {
      try {
        const text = await provider.hover(at, withTimeout(signal));
        if (text?.trim()) return ok(`${at.path}:${at.line}:${at.column} (from the language server):\n${text.trim().slice(0, 4000)}`);
        note = "The language server had nothing at that position; this answer is name-based.\n";
      } catch (cause) {
        if (signal?.aborted) throw cause;
        note = `The language server failed (${cause instanceof Error ? cause.message : String(cause)}); this answer is name-based.\n`;
      }
    }
    const name = nameFor(path, input);
    if (!name) return fail("Give `symbol` (a name), or `path` and `line` (and `column`) of a use of it.");
    const { symbols, partial } = await structuralDefinitions(name, path);
    if (!symbols.length) return ok(`${note}Nothing named ${name} in the structural index.${partialNote(partial)}`);
    const out = symbols.slice(0, 3).map((symbol) => `${symbol.path}:${symbol.line} ${symbol.kind} ${qualified(symbol)}\n  ${symbol.signature}${symbol.doc ? `\n  ${symbol.doc}` : ""}`);
    return ok(`${note}Name-based (the declaration as written; no type information):\n${out.join("\n")}${symbols.length > 3 ? `\n… ${symbols.length - 3} more with that name.` : ""}`);
  };

  const diagnostics = async (paths: string[], signal?: AbortSignal): Promise<ToolOutput> => {
    if (!paths.length) return fail("Give `path` or `paths`: the files to check.");
    const out: string[] = [];
    const semantic = service.semantic;
    const supported = semantic ? paths.filter((path) => semantic.supports(path)) : [];
    let semanticFailed: string | undefined;
    if (semantic && supported.length) {
      try {
        const found: CodeDiagnostic[] = fromProvider(await semantic.diagnostics(supported, withTimeout(signal)));
        const shown = found.filter((diagnostic) => visible(diagnostic.path));
        out.push(`${shown.length} diagnostic${shown.length === 1 ? "" : "s"} in ${supported.join(", ")} (from the language server):`);
        for (const diagnostic of shown.slice(0, MAX_LOCATIONS)) {
          out.push(`${diagnostic.path}:${diagnostic.line}:${diagnostic.column} ${diagnostic.severity}${diagnostic.code ? ` ${diagnostic.code}` : ""}: ${diagnostic.message.split("\n")[0]}`);
        }
        if (shown.length > MAX_LOCATIONS) out.push(`… ${shown.length - MAX_LOCATIONS} more.`);
      } catch (cause) {
        if (signal?.aborted) throw cause;
        semanticFailed = cause instanceof Error ? cause.message : String(cause);
      }
    }
    const rest = semantic && supported.length && !semanticFailed ? paths.filter((path) => !supported.includes(path)) : paths;
    if (rest.length) {
      const why = semanticFailed ? `The language server failed (${semanticFailed}), so` : "No language server covers these files, so";
      out.push(`${why} only syntax was checked (no types, no unresolved names):`);
      for (const path of rest) {
        const errors = await index.syntaxErrors(path);
        if (errors === undefined) out.push(`${path}: not a source file the parser reads.`);
        else if (!errors.length) out.push(`${path}: no syntax errors.`);
        else for (const error of errors) out.push(`${path}:${error.line}:${error.column} error: ${error.message}`);
      }
    }
    return ok(out.join("\n"));
  };

  return {
    name: "code",
    description: [
      "Understand code without reading whole files.",
      "op=map: a ranked outline of a directory (the files the rest of the code depends on first, with their main symbols), within budgetTokens; start here in unfamiliar code.",
      "op=outline: the symbols of one file with line ranges.",
      "op=definition / references / hover: where a symbol is defined, where it is used, its declaration; give `symbol`, or `path` + `line` (+ `column`) of a use.",
      "op=diagnostics: errors in files.",
      "Answers come from a language server when one covers the file; otherwise from a name-based index, and then they say so: a name-based answer can include unrelated symbols spelled the same.",
    ].join(" "),
    inputSchema: schema,
    kind: "read",
    // `read` rules govern it, so whatever read may not open, code may not either.
    describe: (input) => ({ paths: decided(input), tool: "read" }),
    async run(input, signal) {
      let paths: string[];
      let decidedPaths: string[];
      try {
        paths = touched(input);
        decidedPaths = decided(input);
      } catch (cause) {
        return fail(cause instanceof Error ? cause.message : String(cause));
      }
      if (decidedPaths.length) {
        const verdict = decide(decidedPaths);
        if (verdict.decision !== "allow") return fail(`Not run: ${verdict.reason}`);
      }
      service.noticeChanges();
      const path = input.path !== undefined ? paths[0] : undefined;
      if (path && input.op !== "map" && !(await workbench.exists(path))) return fail(`${path} does not exist.`);
      let result: ToolOutput;
      switch (input.op) {
        case "outline":
          if (!path) return fail("Give `path`: the file to outline.");
          result = await outline(path);
          break;
        case "definition": result = await definition(path, input, signal); break;
        case "references": result = await references(path, input, signal); break;
        case "hover": result = await hover(path, input, signal); break;
        case "diagnostics": result = await diagnostics(paths, signal); break;
        case "map": {
          const dir = path ?? workbench.relative(".");
          if (!(await workbench.exists(dir))) return fail(`${dir} does not exist.`);
          if (isIndexable(dir)) return fail(`${dir} is a file. Use op=outline for a file, or map its directory.`);
          const map = await service.map(dir, { ...(input.budgetTokens ? { budgetTokens: input.budgetTokens } : {}), visible });
          result = ok(map.text);
          break;
        }
      }
      return { ok: result.ok, text: bounded(result.text) };
    },
  };
}

