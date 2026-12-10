/**
 * The `execute_js` extension: one tool that runs a small program over
 * read-only functions and returns only its answer.
 *
 * The tool is a `LetherTool` of kind `read`, so it passes the gateway (hooks,
 * rules, a bound on the result) like every other tool, and it reaches plan
 * mode and read-only explorers. Inside a program each function checks the
 * thread's rules again for every file it touches, so a deny rule holds there
 * exactly as it does for a direct call.
 */
import type { ToolFn } from "glove-scratchpad/fns";
import { z } from "zod";
import type { LetherExtension } from "../extension.js";
import type { LetherTool } from "../gateway.js";
import type { Session } from "../session.js";
import type { LetherThread } from "../threads.js";
import { fsFunctions, type FsLimits } from "./fs.js";
import { gitFunctions } from "./git.js";
import { ReplRegistry, type RegisterOptions, type ReplFunction, type ReplGroup } from "./registry.js";
import { DEFAULT_LIMITS, runReplProgram, type ReplLimits } from "./runner.js";

export interface ReplOptions extends Partial<ReplLimits>, Partial<FsLimits> {
  /** Offer `fs.*`. Default true. */
  fs?: boolean;
  /** Offer `git.*`. Default true. */
  git?: boolean;
  /** Characters the function list in the tool description may take. Past it, a group is named and `help("group")` lists it. Default 4000. */
  maxCatalogChars?: number;
}

export interface ReplExtension extends LetherExtension {
  /**
   * Add a group of read-only functions programs can call as `group.name(...)`.
   * Threads built after this see the group in the tool description; programs
   * run after it can call it. See `ReplRegistry.register`.
   */
  registerFunctions(group: string, fns: Readonly<Record<string, ReplFunction>> | ReadonlyArray<ToolFn>, options: RegisterOptions): void;
  readonly registry: ReplRegistry;
}

const EXAMPLE = `const hits = fs.grep("loadConfig\\\\(", { glob: "*.ts" });
const files = [...new Set(hits.map((h) => h.path))];
const texts = fs.read(files);
return files.map((path, i) => ({ path, lines: texts[i].split("\\n").length, calls: hits.filter((h) => h.path === path).map((h) => h.line) }));`;

function catalog(groups: ReadonlyArray<ReplGroup>, budget: number): string {
  const full = groups.map((group) => [
    `${group.name}: ${group.description}`,
    ...Object.values(group.functions).map((fn) => `  ${group.name}.${fn.signature}${fn.description ? `: ${fn.description}` : ""}`),
  ].join("\n"));
  const lines: string[] = [];
  let used = 0;
  // Groups come in registration order, so fs and git are always shown in full.
  for (const [index, text] of full.entries()) {
    const group = groups[index]!;
    if (used + text.length <= budget) {
      lines.push(text);
      used += text.length;
    } else {
      const short = `${group.name}: ${group.description} (${Object.keys(group.functions).length} functions; help("${group.name}") lists them)`;
      lines.push(short);
      used += short.length;
    }
  }
  return lines.join("\n");
}

export function describeTool(groups: ReadonlyArray<ReplGroup>, limits: ReplLimits, maxCatalogChars: number): string {
  return [
    "Run one small JavaScript program over read-only functions and get back only its final value. Use it when an answer takes several reads (search, filter, read slices, compare) so they cost one call instead of many. Nothing in a program can change files or run commands; use the direct tools for that.",
    `The result is the value of the last expression, or of a top-level return, as JSON. Keep it small: return counts, paths, line numbers and short excerpts, never whole files. It is cut at ${limits.maxValueChars} characters and console.log output at ${limits.maxPrintChars}. Each call starts empty: nothing carries over to the next.`,
    "Every file a function touches is checked against the same rules as the read tool: a refused read throws inside the program and is listed in the result. Reading a file here does not count as reading it for an edit; read it with the read tool before you change it.",
    `Language: a sandboxed JavaScript: const/let, arrow functions, destructuring, spread, template strings, loops, if/switch, try/catch, array and string methods, Object, JSON, Math, new Set/Map/Date/RegExp. No import, require, process, fetch, class or this. await is optional. Function calls run one after another; Promise.all is accepted, and fs.read([...paths]) reads several files at once. A program is stopped after ${Math.round(limits.timeoutMs / 1000)} s, ${limits.maxCalls} function calls, or a step budget that ends endless loops. Paths are relative to the project root or your working directory.`,
    `Functions:\n${catalog(groups, maxCatalogChars)}`,
    `Example:\n${EXAMPLE}`,
  ].join("\n\n");
}

export function replExtension(options: ReplOptions = {}): ReplExtension {
  const { fs = true, git = true, maxCatalogChars = 4_000, maxFileBytes = 2_000_000, maxEntries = 2_000, ...rest } = options;
  const limits: ReplLimits = { ...DEFAULT_LIMITS, ...rest };
  const registry = new ReplRegistry();
  if (fs) registry.register("fs", fsFunctions({ maxFileBytes, maxEntries }), { description: "files in the project, read-only." });
  if (git) registry.register("git", gitFunctions(), { description: "the project's git history and working-tree changes, read-only." });

  const tool = (session: Session, thread: LetherThread): LetherTool<{ code: string }> => ({
    name: "execute_js",
    description: describeTool(registry.groups(), limits, maxCatalogChars),
    inputSchema: z.object({ code: z.string().min(1).describe("The program. Its last expression, or a top-level return, is the result.") }),
    kind: "read",
    run: (input, signal) => runReplProgram(input.code, { session, thread, groups: registry.groups(), limits, ...(signal ? { signal } : {}) }),
  });

  return {
    name: "repl",
    registry,
    registerFunctions: (group, fns, registerOptions) => registry.register(group, fns, registerOptions),
    tools: (session, thread) => [tool(session, thread)],
  };
}
