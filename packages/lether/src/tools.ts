/**
 * The tools a Lether thread works with: read, write, edit, glob, grep, shell,
 * tasks, verify, message, ask and submit_review.
 */
import { join } from "node:path";
import { z } from "zod";
import { unifiedDiff } from "./diff.js";
import { detectCheckProfile, recogniseCheck, summarise } from "./evidence.js";
import type { ToolOutput, ZodLetherTool } from "./gateway.js";
import { describeAcceptance, type LedgerOp } from "./ledger.js";
import { matchPath } from "./permissions.js";
import type { Session } from "./session.js";
import { ThreadError, type LetherThread } from "./threads.js";
import { hashContent, type HostWorkbench, type JobRead } from "./workbench.js";

const ok = (text: string): ToolOutput => ({ ok: true, text });
const fail = (text: string): ToolOutput => ({ ok: false, text });

function numbered(lines: ReadonlyArray<string>, first: number): string {
  const width = String(first + lines.length - 1).length;
  return lines.map((line, index) => `${String(first + index).padStart(width)}\t${line}`).join("\n");
}

/** How long one call may spend naming enclosing symbols; past it the rest go unnamed. */
const SYMBOL_BUDGET_MS = 300;
/** Grep match lines labelled with their enclosing symbol, at most. */
const SYMBOL_LABELS = 40;

/**
 * Names the symbol around a range of a file (`in RefundService.create`)
 * through the session's symbol source, within a deadline shared by one call.
 * Never throws: a label is a nicety, and a read must not fail for want of one.
 */
function symbolLabeller(session: Session): (path: string, line: number, endLine?: number) => Promise<string | undefined> {
  const source = session.symbols;
  const deadline = Date.now() + SYMBOL_BUDGET_MS;
  return async (path, line, endLine) => {
    const left = deadline - Date.now();
    if (!source || left <= 0) return undefined;
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeout = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), left); });
      return await Promise.race([source.enclosing(path, line, endLine).catch(() => undefined), timeout]);
    } catch {
      return undefined;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}

const READ_MAX_LINES = 2000;
/** Characters one read call returns across all its files; the gateway's bound would cut mid-line. */
const READ_BUDGET = 20_000;

const rangeSchema = z.object({
  path: z.string().describe("Path relative to the project root or the working directory."),
  offset: z.number().int().min(1).optional().describe("First line to return, from 1."),
  limit: z.number().int().min(1).optional().describe(`Most lines to return. Default ${READ_MAX_LINES}.`),
});

export type ReadInput = { path?: string; offset?: number; limit?: number; files?: Array<z.infer<typeof rangeSchema>> };

function readItems(input: ReadInput): Array<z.infer<typeof rangeSchema>> {
  const items = input.path !== undefined ? [{ path: input.path, ...(input.offset ? { offset: input.offset } : {}), ...(input.limit ? { limit: input.limit } : {}) }] : [];
  return [...items, ...(input.files ?? [])];
}

export function readTool(session: Session, thread: LetherThread): ZodLetherTool<ReadInput> {
  const workbench = session.workbenchFor(thread);
  return {
    name: "read",
    description: [
      "Read text files in the project. Returns numbered lines. A file must be read before it can be edited.",
      "Read one file with path (and offset and limit for part of a large one), or several files and ranges at once with files: one call for everything you need is faster than one call each.",
      "A file may appear in files more than once, for several ranges.",
    ].join(" "),
    inputSchema: z.object({
      path: rangeSchema.shape.path.optional(),
      offset: rangeSchema.shape.offset,
      limit: rangeSchema.shape.limit,
      files: z.array(rangeSchema).max(20).optional().describe("Several files or ranges, read in order."),
    }),
    kind: "read",
    describe: (input) => ({ paths: [...new Set(readItems(input).map((item) => workbench.relative(item.path)))] }),
    async run(input) {
      const items = readItems(input);
      if (!items.length) return fail("Give path, or files with at least one entry.");
      const sections: string[] = [];
      const read: string[] = [];
      const label = symbolLabeller(session);
      let budget = READ_BUDGET;
      let allOk = true;
      for (const item of items) {
        const path = workbench.relative(item.path);
        const failed = (text: string) => { allOk = false; sections.push(items.length > 1 ? `==> ${path} <==\n${text}` : text); };
        if (budget <= 0) { failed("Not read: this call's output budget is used up. Read it in another call."); continue; }
        if (!(await workbench.exists(item.path))) { failed(`${path} does not exist.`); continue; }
        let content: string;
        try {
          content = await workbench.readFile(item.path);
        } catch (cause) {
          failed(`${path} could not be read: ${cause instanceof Error ? cause.message : String(cause)}`);
          continue;
        }
        if (content.includes("\u0000")) { failed(`${path} is a binary file.`); continue; }
        session.noteRead(path, hashContent(content));
        const lines = content.split("\n");
        const first = item.offset ?? 1;
        let slice = lines.slice(first - 1, first - 1 + (item.limit ?? READ_MAX_LINES));
        if (!slice.length) {
          sections.push(`${path} has ${lines.length} lines; nothing at line ${first}.`);
          read.push(`${path} (past the end)`);
          continue;
        }
        let body = numbered(slice, first);
        let cut = false;
        if (body.length > budget) {
          // Keep whole lines that fit and say where to go on from.
          let size = 0;
          let count = 0;
          for (const line of body.split("\n")) { if (size + line.length + 1 > budget) break; size += line.length + 1; count++; }
          slice = slice.slice(0, Math.max(1, count));
          body = numbered(slice, first);
          cut = true;
        }
        budget -= body.length;
        const last = first + slice.length - 1;
        const partial = last < lines.length || first > 1;
        const symbol = partial ? await label(path, first, last) : undefined;
        const range = partial ? `lines ${first}-${last} of ${lines.length}${symbol ? ` in ${symbol}` : ""}` : "";
        const more = cut ? `; output budget reached, read from offset ${last + 1} to continue` : "";
        read.push(`${path}:${first}-${last}`);
        sections.push(items.length > 1
          ? `==> ${path}${range ? ` (${range}${more})` : ""} <==\n${body}`
          : `${body}${range ? `\n(${range}${more})` : ""}`);
      }
      return { ok: allOk, text: sections.join("\n\n"), summary: `read ${read.join(", ") || "nothing"}${allOk ? "" : " (some files failed)"}` };
    },
  };
}

/** Why a write to `path` must wait, or undefined when it may go ahead. */
async function staleRead(session: Session, workbench: HostWorkbench, path: string, absoluteInput: string): Promise<string | undefined> {
  if (!(await workbench.exists(absoluteInput))) return undefined;
  const seen = session.readHash(path);
  if (seen === undefined) return `Read ${path} before changing it.`;
  const now = hashContent(await workbench.readFile(absoluteInput));
  if (now !== seen) return `${path} changed since you read it. Read it again, then make the change.`;
  return undefined;
}

export function writeTool(session: Session, thread: LetherThread): ZodLetherTool<{ path: string; content: string }> {
  const workbench = session.workbenchFor(thread);
  return {
    name: "write",
    description: "Create a file, or replace the whole content of one you have read. Prefer edit for a change to part of a file.",
    inputSchema: z.object({ path: z.string(), content: z.string() }),
    kind: "edit",
    describe: (input) => ({ paths: [workbench.relative(input.path)] }),
    async run(input) {
      const path = workbench.relative(input.path);
      const stale = await staleRead(session, workbench, path, input.path);
      if (stale) return fail(stale);
      const existed = await workbench.exists(input.path);
      await workbench.writeFile(input.path, input.content);
      session.noteRead(path, hashContent(input.content));
      session.touched();
      await session.hooks.emit("FileChanged", { thread: thread.id, tool: "write", path });
      const lines = input.content.split("\n").length;
      return { ok: true, text: `${existed ? "Replaced" : "Created"} ${path} (${lines} lines).`, summary: `${existed ? "replaced" : "created"} ${path} (${lines} lines)` };
    },
    summarize: (input, output) => `write ${input.path} failed: ${output.text.split("\n")[0]}`,
  };
}

const oneEdit = z.object({
  path: z.string().optional().describe("The file. Default: the top-level path."),
  old: z.string().describe("The exact text to replace, with enough context to be unique."),
  new: z.string().describe("The text to put in its place."),
  all: z.boolean().optional().describe("Replace every occurrence."),
});

export type EditInput = { path?: string; old?: string; new?: string; all?: boolean; edits?: Array<z.infer<typeof oneEdit>> };

/** The edits a call asks for, or why it cannot be read. */
function editItems(input: EditInput): Array<{ path: string; old: string; new: string; all?: boolean }> | string {
  const items: Array<{ path: string; old: string; new: string; all?: boolean }> = [];
  if (input.old !== undefined || input.new !== undefined) {
    if (input.path === undefined || input.old === undefined || input.new === undefined) return "A single edit needs path, old and new.";
    items.push({ path: input.path, old: input.old, new: input.new, ...(input.all ? { all: true } : {}) });
  }
  for (const [index, edit] of (input.edits ?? []).entries()) {
    const path = edit.path ?? input.path;
    if (path === undefined) return `Edit ${index + 1} in edits has no path, and there is no top-level path.`;
    items.push({ path, old: edit.old, new: edit.new, ...(edit.all ? { all: true } : {}) });
  }
  return items.length ? items : "Give path, old and new, or a list of edits.";
}

const EDIT_DIFF_CHARS = 6000;

export function editTool(session: Session, thread: LetherThread): ZodLetherTool<EditInput> {
  const workbench = session.workbenchFor(thread);
  return {
    name: "edit",
    description: [
      "Replace exact text in files you have read. `old` must match the file exactly and occur once, unless `all` is true.",
      "Make one edit with path, old and new, or several with edits (each may name its own path): one call for a whole change is faster than one call per edit.",
      "Edits to one file apply in order and all together, or not at all; a file whose edits fail is left as it was. The result shows the diff that was applied.",
    ].join(" "),
    inputSchema: z.object({
      path: z.string().optional(),
      old: oneEdit.shape.old.optional(),
      new: oneEdit.shape.new.optional(),
      all: oneEdit.shape.all,
      edits: z.array(oneEdit).max(50).optional().describe("Several edits, applied in order."),
    }),
    kind: "edit",
    describe: (input) => {
      const items = editItems(input);
      return typeof items === "string" ? {} : { paths: [...new Set(items.map((item) => workbench.relative(item.path)))] };
    },
    async run(input) {
      const items = editItems(input);
      if (typeof items === "string") return fail(items);
      const files = new Map<string, { input: string; edits: typeof items }>();
      for (const item of items) {
        const path = workbench.relative(item.path);
        const entry = files.get(path) ?? { input: item.path, edits: [] };
        entry.edits.push(item);
        files.set(path, entry);
      }
      const results: string[] = [];
      const summary: string[] = [];
      let allOk = true;
      const share = Math.max(1500, Math.floor(EDIT_DIFF_CHARS / files.size));
      for (const [path, { input: target, edits }] of files) {
        const refuse = (reason: string) => {
          allOk = false;
          results.push(`${path}: not changed. ${reason}`);
          summary.push(`${path} failed`);
        };
        if (!(await workbench.exists(target))) { refuse(`${path} does not exist. Use write to create it.`); continue; }
        const stale = await staleRead(session, workbench, path, target);
        if (stale) { refuse(stale); continue; }
        const original = await workbench.readFile(target);
        let content = original;
        const places: string[] = [];
        let problem: string | undefined;
        for (const [index, edit] of edits.entries()) {
          const which = edits.length > 1 ? `Edit ${index + 1} of ${edits.length}: ` : "";
          if (edit.old === edit.new) { problem = `${which}\`old\` and \`new\` are the same.`; break; }
          if (!edit.old) { problem = `${which}\`old\` is empty. Use write to create or replace a whole file.`; break; }
          const count = content.split(edit.old).length - 1;
          if (count === 0) { problem = `${which}\`old\` was not found in ${path}${index > 0 ? " after the edits before it" : ""}. It must match exactly, including whitespace.`; break; }
          if (count > 1 && !edit.all) { problem = `${which}\`old\` occurs ${count} times in ${path}. Add context to make it unique, or set all.`; break; }
          const line = content.slice(0, content.indexOf(edit.old)).split("\n").length;
          places.push(`line ${line}${count > 1 ? ` and ${count - 1} more place${count > 2 ? "s" : ""}` : ""}`);
          content = edit.all ? content.split(edit.old).join(edit.new) : content.replace(edit.old, () => edit.new);
        }
        if (problem) { refuse(`${problem}${edits.length > 1 ? " None of the edits to this file were applied." : ""}`); continue; }
        await workbench.writeFile(target, content);
        session.noteRead(path, hashContent(content));
        session.touched();
        await session.hooks.emit("FileChanged", { thread: thread.id, tool: "edit", path });
        const diff = unifiedDiff(path, original, content, { maxChars: share });
        const added = diff.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++")).length;
        const removed = diff.split("\n").filter((line) => line.startsWith("-") && !line.startsWith("---")).length;
        results.push(`Edited ${path} at ${places.join(", ")}.\n${diff}`);
        summary.push(`${path} (+${added} -${removed})`);
      }
      return { ok: allOk, text: results.join("\n\n"), summary: `edited ${summary.join(", ")}` };
    },
  };
}

export function globTool(session: Session, thread: LetherThread): ZodLetherTool<{ pattern: string }> {
  return {
    name: "glob",
    description: "List project files whose path matches a pattern such as `src/**/*.ts` or `*.test.ts`. Ignored files are left out.",
    inputSchema: z.object({ pattern: z.string() }),
    kind: "read",
    async run(input) {
      const files = (await session.workbenchFor(thread).listFiles()).filter((file) => matchPath(input.pattern, file));
      if (!files.length) return ok(`No files match ${input.pattern}.`);
      const shown = files.slice(0, 200);
      return ok(shown.join("\n") + (files.length > shown.length ? `\n(${files.length - shown.length} more; narrow the pattern)` : ""));
    },
    summarize: (input, output) => `glob ${input.pattern}: ${output.text.startsWith("No files") ? "no files" : `${output.text.split("\n").length} lines`}`,
  };
}

/** Add ` (in Symbol)` to grep match lines (`path:line:text`), as many as the labeller's budget allows. */
async function labelMatches(text: string, label: (path: string, line: number) => Promise<string | undefined>): Promise<string> {
  const lines = text.split("\n");
  let labelled = 0;
  for (const [index, line] of lines.entries()) {
    if (labelled >= SYMBOL_LABELS) break;
    const match = /^([^:\n]+):(\d+):/.exec(line);
    if (!match) continue;
    labelled++;
    const symbol = await label(match[1]!, Number(match[2]));
    if (symbol) lines[index] = `${line}  (in ${symbol})`;
  }
  return lines.join("\n");
}

export type GrepInput = { pattern?: string; patterns?: string[]; path?: string; glob?: string; context?: number; ignoreCase?: boolean };

export function grepTool(session: Session, thread: LetherThread): ZodLetherTool<GrepInput> {
  const workbench = session.workbenchFor(thread);
  return {
    name: "grep",
    description: "Search file contents with regular expressions. Returns `path:line:text`. Give one pattern, or several in patterns to search for each in one call (results come back per pattern). Narrow with `path` (a directory or file) or `glob` (such as `*.ts`).",
    inputSchema: z.object({
      pattern: z.string().optional().describe("A regular expression."),
      patterns: z.array(z.string()).max(10).optional().describe("Several regular expressions, each searched for separately."),
      path: z.string().optional(),
      glob: z.string().optional(),
      context: z.number().int().min(0).max(10).optional().describe("Lines to show around each match."),
      ignoreCase: z.boolean().optional(),
    }),
    kind: "read",
    describe: (input) => (input.path ? { paths: [workbench.relative(input.path)] } : {}),
    async run(input, signal) {
      const patterns = [...(input.pattern !== undefined ? [input.pattern] : []), ...(input.patterns ?? [])];
      if (!patterns.length) return fail("Give pattern, or patterns with at least one entry.");
      const target = input.path ? workbench.relative(input.path) : ".";
      const maxOutput = Math.max(3000, Math.floor(16_000 / patterns.length));
      const sections: string[] = [];
      const counts: string[] = [];
      let allOk = true;
      for (const pattern of patterns) {
        const args = ["--line-number", "--no-heading", "--color", "never", "--max-columns", "300", "--max-count", "50"];
        if (input.ignoreCase) args.push("--ignore-case");
        if (input.context) args.push("--context", String(input.context));
        if (input.glob) args.push("--glob", input.glob);
        args.push("-e", pattern, "--", target);
        let result = await workbench.run("rg", args, { cwd: ".", maxOutput, ...(signal ? { signal } : {}) });
        if (result.exit === 127) {
          const fallback = ["-rnE", ...(input.ignoreCase ? ["-i"] : []), ...(input.glob ? [`--include=${input.glob}`] : []), "--exclude-dir=.git", "--exclude-dir=node_modules", "-e", pattern, "--", target];
          result = await workbench.run("grep", fallback, { cwd: ".", maxOutput, ...(signal ? { signal } : {}) });
        }
        let text: string;
        if (result.exit === 1 && !result.output.trim()) {
          text = `No matches for ${pattern}.`;
          counts.push(`${pattern}: none`);
        } else if (result.exit > 1) {
          allOk = false;
          text = result.output.trim() || `The search failed with exit ${result.exit}.`;
          counts.push(`${pattern}: failed`);
        } else {
          // Searching "." prefixes every path with "./"; results name paths from the root.
          text = await labelMatches(result.output.trimEnd().replace(/^\.\//gm, ""), symbolLabeller(session));
          counts.push(`${pattern}: ${text.split("\n").length} lines`);
        }
        sections.push(patterns.length > 1 ? `==> ${pattern} <==\n${text}` : text);
      }
      return { ok: allOk, text: sections.join("\n\n"), summary: `grep ${counts.join("; ")}` };
    },
  };
}

/** Commands named by an open task's `command` acceptance: their results are evidence too. */
function acceptanceCommands(session: Session): Set<string> {
  const commands = new Set<string>();
  for (const task of session.ledger.open()) {
    for (const acceptance of task.accept) if (acceptance.kind === "command") commands.add(acceptance.command.trim());
  }
  return commands;
}

function describeJob(read: JobRead, label = read.handle): string {
  const seconds = Math.round(read.durationMs / 1000);
  const state = read.running ? `still running (${seconds} s so far)` : read.status === "killed" ? `stopped (exit ${read.exit})` : `exited ${read.exit} after ${seconds} s`;
  return `${read.output.trimEnd() || "(no new output)"}\n\n${label}: ${state}.${read.truncated ? ` Output was cut; the full log is ${read.log}.` : ""}`;
}

type ShellInput = {
  command?: string; timeoutMs?: number; background?: boolean;
  handle?: string; kill?: boolean;
  service?: string; readyPattern?: string; port?: number;
};

export function shellTool(session: Session, thread: LetherThread): ZodLetherTool<ShellInput> {
  const workbench = session.workbenchFor(thread);
  /** The command a read or kill acts on: it is governed by the rules for that command. */
  const target = (input: ShellInput): string => {
    if (input.handle !== undefined) {
      const command = workbench.jobCommand(input.handle);
      if (command === undefined) throw new Error(`There is no background command ${input.handle}. Handles are shown when a command moves to the background.`);
      return command;
    }
    if (input.service !== undefined && input.command === undefined) {
      const handle = workbench.serviceHandle(input.service);
      if (!handle) throw new Error(`There is no service named ${input.service}. Start one with { service, command }.`);
      return workbench.jobCommand(handle)!;
    }
    if (input.command === undefined || !input.command.trim()) throw new Error("Give a command, or a handle to read, or a service.");
    return input.command;
  };
  return {
    name: "shell",
    description: [
      "Run a shell command in the project. The working directory and exported variables carry over between calls, as in a terminal.",
      "A command still running after timeoutMs moves to the background and you get a handle (bg_N) with the output so far; `background: true` does that at once.",
      "`{ handle }` returns output since the last read and whether it still runs; `{ handle, kill: true }` stops it.",
      "For a dev server use `{ service: \"name\", command, readyPattern or port }`: it waits until the server is ready. `{ service }` reads it, `{ service, kill: true }` stops it.",
      "Long output is cut in the middle; the full text is kept in a log file whose path is returned.",
    ].join(" "),
    inputSchema: z.object({
      command: z.string().optional(),
      timeoutMs: z.number().int().min(1000).max(1_800_000).optional().describe("How long to wait before moving the command to the background, or for a service to be ready. Default 120000 (60000 for a service)."),
      background: z.boolean().optional().describe("Start in the background and return a handle at once."),
      handle: z.string().optional().describe("A background command's handle, such as bg_1."),
      kill: z.boolean().optional().describe("With handle or service: stop it and everything it started."),
      service: z.string().optional().describe("A name for a long-running service such as a dev server."),
      readyPattern: z.string().optional().describe("With service: a regular expression the output matches once it is ready."),
      port: z.number().int().min(1).max(65535).optional().describe("With service: a port on 127.0.0.1 that accepts connections once it is ready."),
    }),
    kind: "shell",
    describe: (input) => {
      const command = target(input);
      if (input.command !== undefined) return { command };
      // Reading or stopping a running job starts nothing: the command was allowed or approved when it
      // started, so asking again would ask a person twice about one command. A deny rule that now
      // covers the command still holds.
      const verdict = session.policyFor(thread).decide({ tool: "shell", kind: "shell", command });
      if (verdict.decision === "deny" && verdict.rule) throw new Error(`Not allowed: ${verdict.reason}`);
      return { kind: "internal" as const };
    },
    async run(input, signal) {
      try {
        if (input.handle !== undefined) {
          const read = input.kill ? await workbench.killBackground(input.handle) : await workbench.readBackground(input.handle);
          return ok(describeJob(read));
        }
        if (input.service !== undefined && input.command === undefined) {
          const handle = workbench.serviceHandle(input.service);
          if (!handle) return fail(`There is no service named ${input.service}. Start one with { service, command }.`);
          const read = input.kill ? await workbench.stopService(input.service) : await workbench.readBackground(handle);
          return ok(describeJob(read, `service ${input.service} (${handle})`));
        }
        const command = (input.command ?? "").trim();
        if (!command) return fail("Give a command, or a handle to read, or a service.");
        if (input.service !== undefined) {
          const started = await workbench.startService({
            name: input.service, command,
            ...(input.readyPattern !== undefined ? { readyPattern: input.readyPattern } : {}),
            ...(input.port !== undefined ? { port: input.port } : {}),
            ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
          });
          session.touched();
          const state = started.ready
            ? `service ${started.name} is ready as ${started.handle}. Read it with { handle: "${started.handle}" }; stop it with { service: "${started.name}", kill: true }.`
            : `service ${started.name} did not start: ${started.reason}.`;
          const body = `${started.output.trimEnd() || "(no output)"}\n\n${state}${started.truncated ? ` Full log: ${started.log}` : ""}`;
          return started.ready ? ok(body) : fail(body);
        }

        const scope = workbench.cwd;
        const check = recogniseCheck(session.profile, command);
        const counts = !input.background && (check !== undefined || (scope === "." && acceptanceCommands(session).has(command)));
        const before = counts ? await session.tree(true) : undefined;
        const cwdBefore = workbench.cwd;
        const outcome = await workbench.shell(command, {
          ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {}),
          ...(input.background ? { background: true } : {}),
          ...(signal ? { signal } : {}),
        });
        session.touched();
        if (outcome.background) {
          const { job } = outcome;
          const why = outcome.reason === "requested" ? "Started in the background" : "Still running at the time limit, so it was moved to the background";
          return ok(`${job.output.trimEnd() || "(no output yet)"}\n\n${why} as ${job.handle}. Read new output with { handle: "${job.handle}" }; stop it with { handle: "${job.handle}", kill: true }. Its directory and variable changes do not carry over.${before !== undefined ? " Its result is not recorded as evidence; run it in the foreground with a longer timeoutMs, or use verify." : ""}`);
        }
        const result = outcome.result;
        if (workbench.cwd !== cwdBefore) await session.hooks.emit("CwdChanged", { thread: thread.id, cwd: workbench.cwd });

        const notes: string[] = [];
        if (before !== undefined) {
          const after = await session.tree(true);
          const evidence = session.evidence.record({
            check: check ?? command, scope: check ? scope : ".", tree: before, exit: result.exit,
            summary: summarise(result.output, result.exit), durationMs: result.durationMs, ...(result.log ? { log: result.log } : {}),
          });
          notes.push(after === before
            ? `Recorded as evidence ${evidence.id} (${check ?? "command"}, ${result.exit === 0 ? "passed" : "failed"}) for the current tree.`
            : `The command changed files, so its result (${evidence.id}) does not count for the tree as it is now. Run it again to verify.`);
        }
        if (result.log) notes.push(`Full output: ${result.log}`);
        if (workbench.cwd !== cwdBefore) notes.push(`Working directory is now ${workbench.cwd}.`);
        const body = `${result.output.trimEnd() || "(no output)"}\n\nexit ${result.exit} in ${result.durationMs} ms${notes.length ? `\n${notes.join("\n")}` : ""}`;
        return result.exit === 0 ? ok(body) : fail(body);
      } catch (cause) {
        // A command never throws: the Executor would retry it, and a command is not idempotent.
        return fail(cause instanceof Error ? cause.message : String(cause));
      }
    },
  };
}

const acceptanceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("check"), check: z.string().describe("A check name such as test or typecheck."), scope: z.string().optional() }),
  z.object({ kind: z.literal("command"), command: z.string().describe("A command that must exit 0.") }),
  z.object({ kind: z.literal("review") }),
  z.object({ kind: z.literal("stated"), statement: z.string().describe("What done means, when no machine can check it.") }),
]);

const opSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add"), title: z.string(), detail: z.string().optional(), dependsOn: z.array(z.string()).optional(), accept: z.array(acceptanceSchema).optional() }),
  z.object({ op: z.literal("start"), id: z.string() }),
  z.object({ op: z.literal("complete"), id: z.string() }),
  z.object({ op: z.literal("block"), id: z.string(), reason: z.string(), question: z.string().optional() }),
  z.object({ op: z.literal("cancel"), id: z.string(), reason: z.string() }),
  z.object({ op: z.literal("note"), id: z.string(), note: z.string() }),
  z.object({ op: z.literal("reorder"), order: z.array(z.string()) }),
]);

export function tasksTool(session: Session, thread: LetherThread): ZodLetherTool<{ revision: number; ops: Array<z.infer<typeof opSchema>> }> {
  const view = () => session.ledger.render(thread.depth === 0 ? undefined : thread.id);
  return {
    name: "tasks",
    description: [
      "Change the task ledger with operations: add, start, complete, block, cancel, note, reorder.",
      "Pass the revision shown in <tasks revision=\"N\">; a stale revision is refused so you never overwrite a change you have not seen.",
      "All operations in one call apply together or not at all. One task may be in progress at a time.",
      "A task completes only when its acceptance checks have passing evidence on the files as they are now: run verify first.",
    ].join(" "),
    inputSchema: z.object({ revision: z.number().int().min(0), ops: z.array(opSchema).min(1) }),
    kind: "internal",
    async run(input) {
      // TaskCompleted is raised by the ledger, before a completion is recorded, so a handler can veto it.
      const result = await session.ledger.apply(input.ops as LedgerOp[], input.revision, thread.id);
      if (!result.ok) return fail(`${result.error}\nNothing was changed.\n${await view()}`);
      for (const id of result.added ?? []) await session.hooks.emit("TaskCreated", { thread: thread.id, task: session.ledger.get(id) });
      for (const op of input.ops) if (op.op === "block" && op.question?.trim()) session.noteQuestion(thread.id, op.question.trim());
      return ok(`${result.added?.length ? `Added ${result.added.join(", ")}.\n` : ""}${await view()}`);
    },
    summarize: (input, output) => `tasks ${input.ops.map((op) => (op.op === "add" ? `add "${op.title}"` : op.op === "reorder" ? "reorder" : `${op.op} ${op.id}`)).join(", ")}: ${output.ok ? "applied" : "refused"} (the current ledger is in <tasks>)`,
  };
}

/** The line an old shell result shrinks to: "ran npm test, exit 0, 312 lines". */
export function shellSummary(input: { command: string }, output: ToolOutput): string {
  const exit = /\n\nexit (\d+) in \d+ ms/.exec(output.text)?.[1];
  const body = output.text.split(/\n\nexit \d+ in \d+ ms/)[0] ?? "";
  const lines = body === "(no output)" ? 0 : body.split("\n").length;
  const command = input.command.trim().replace(/\s+/g, " ");
  const evidence = /Recorded as evidence (E\d+)/.exec(output.text)?.[1];
  return `ran ${command.length > 120 ? `${command.slice(0, 120)}…` : command}, exit ${exit ?? "?"}, ${lines} line${lines === 1 ? "" : "s"}${evidence ? `, evidence ${evidence}` : ""}`;
}

export function askTool(session: Session, thread: LetherThread): ZodLetherTool<{ question: string; options?: string[] }> {
  return {
    name: "ask",
    description: "Ask the user a question and wait for the answer, for a decision only they can make (which approach, what a requirement means). Offer options when the likely answers are known. Do not ask what you can find out from the code.",
    inputSchema: z.object({
      question: z.string().min(1),
      options: z.array(z.string().min(1)).max(8).optional().describe("Answers to offer. The user may still answer in their own words."),
    }),
    kind: "internal",
    async run(input) {
      const question = input.question.trim();
      if (!session.ask) {
        session.noteQuestion(thread.id, question);
        return fail("Nobody is here to answer: this run has no user present. Block the task that depends on the answer with the tasks tool (op block, with this question as `question`), carry on with whatever does not depend on it, then end your turn. The question reaches the user in your report.");
      }
      await session.hooks.emit("Notification", { thread: thread.id, kind: "question", question, ...(input.options ? { options: input.options } : {}) });
      const answer = (await session.ask({ thread: thread.id, question, ...(input.options?.length ? { options: input.options } : {}) }))?.trim();
      if (!answer) {
        session.noteQuestion(thread.id, question);
        return fail("The user gave no answer. Block the task that depends on it with the question, or proceed on the safest reading and say which you chose.");
      }
      return { ok: true, text: `The user answered: ${answer}`, summary: `asked "${question.slice(0, 80)}"; the user answered: ${answer.slice(0, 120)}` };
    },
  };
}

export const SEVERITIES = ["blocking", "major", "minor"] as const;

const findingSchema = z.object({
  severity: z.enum(SEVERITIES).describe("blocking: the change is wrong or unsafe and must not be accepted. major: should be fixed. minor: worth knowing."),
  title: z.string().min(1).max(200),
  detail: z.string().max(2000).optional().describe("What fails, and the input or caller that shows it."),
  path: z.string().optional(),
  line: z.number().int().min(1).optional(),
});

export type Finding = z.infer<typeof findingSchema>;

/** A verifier's findings as recorded, for the parent's report. */
export interface Review {
  thread: string;
  evidence: string;
  summary: string;
  findings: Finding[];
}

/** One line per finding, for a report. */
export function describeFinding(finding: Finding): string {
  const where = finding.path ? ` (${finding.path}${finding.line ? `:${finding.line}` : ""})` : "";
  return `[${finding.severity}] ${finding.title}${where}${finding.detail ? `: ${finding.detail}` : ""}`;
}

export function submitReviewTool(session: Session, thread: LetherThread, record: (review: Review) => void): ZodLetherTool<{ summary: string; findings: Finding[] }> {
  return {
    name: "submit_review",
    description: "Record your review of the change. List every finding with its severity; an empty list means you found nothing wrong. A review with no blocking findings is recorded as passing review evidence for the files as they are now; one with blocking findings is recorded as failing, and the findings go to your parent. Submit once, after you have checked what you can, then end your turn.",
    inputSchema: z.object({
      summary: z.string().min(1).max(2000).describe("What you checked and how, in a few sentences."),
      findings: z.array(findingSchema).max(50),
    }),
    kind: "internal",
    async run(input) {
      const tree = await session.tree(true);
      const blocking = input.findings.filter((finding) => finding.severity === "blocking");
      const evidence = session.evidence.record({
        check: "review", scope: ".", tree, exit: blocking.length ? 1 : 0,
        summary: `${blocking.length} blocking, ${input.findings.length - blocking.length} other finding${input.findings.length - blocking.length === 1 ? "" : "s"}`,
        durationMs: 0,
      });
      record({ thread: thread.id, evidence: evidence.id, summary: input.summary, findings: input.findings });
      return {
        ok: true,
        text: `Recorded review ${evidence.id}: ${blocking.length ? `failing, ${blocking.length} blocking finding${blocking.length === 1 ? "" : "s"}` : "passing"}. End your turn.`,
        summary: `submitted review ${evidence.id} (${evidence.summary})`,
      };
    },
  };
}

export function verifyTool(session: Session, thread: LetherThread): ZodLetherTool<{ checks?: string[]; scope?: string }> {
  const workbench = session.workbenchFor(thread);
  return {
    name: "verify",
    description: "Run the project's checks (the names in <location>, such as test and typecheck) against the files as they are now, and record the result as evidence. With no arguments it runs what your open tasks need. A check that already passed on the same files is not run again.",
    inputSchema: z.object({
      checks: z.array(z.string()).optional().describe("Check names. Default: what open tasks need, or every check the project has."),
      scope: z.string().optional().describe("Package directory relative to the project root. Default: the package that holds the files you changed, or the root when they span several."),
    }),
    kind: "shell",
    describe: (input) => {
      const names = input.checks?.length ? input.checks : Object.keys(session.profile);
      return { tool: "shell", command: names.map((name) => session.profile[name] ?? name).join(" && ") || "true" };
    },
    summarize: (_input, output) => `verify: ${output.text.split("\n").filter((line) => /^\S+(?: in \S+)?: (passed|FAILED|unknown)/.test(line)).map((line) => line.replace(/ —.*$/, "")).join("; ") || output.text.split("\n")[0]}`,
    async run(input, signal) {
      const chosen = input.scope ? workbench.relative(input.scope, ".") : await session.defaultScope(thread.id);
      /**
       * The command for a check in the chosen package: its own script when it
       * has one and the rules allow it, otherwise the project's at the root.
       */
      let packageProfile: Record<string, string> = {};
      // Where the package's own commands run: the package, or the root for a workspace filter.
      let runIn = chosen;
      if (chosen !== ".") {
        let described;
        try { described = await session.packages.describe?.(chosen); } catch { described = undefined; }
        if (described) {
          packageProfile = described.checks;
          runIn = workbench.relative(described.runIn, ".");
        } else {
          packageProfile = detectCheckProfile(join(workbench.root, chosen), {}, workbench.root);
        }
      }
      const commandFor = (name: string): { command: string; scope: string; cwd: string } | undefined => {
        if (chosen !== ".") {
          const own = packageProfile[name];
          // The rules were asked about the project's commands; a package's own must pass them too.
          if (own && session.policyFor(thread).decide({ tool: "shell", kind: "shell", command: own }).decision === "allow") return { command: own, scope: chosen, cwd: runIn };
          if (input.scope) return session.profile[name] ? { command: session.profile[name]!, scope: chosen, cwd: chosen } : undefined;
        }
        return session.profile[name] ? { command: session.profile[name]!, scope: ".", cwd: "." } : undefined;
      };
      let names = input.checks ?? [];
      if (!names.length) {
        const needed = new Set<string>();
        for (const task of session.ledger.open(thread.depth === 0 ? undefined : thread.id)) {
          for (const acceptance of task.accept) if (acceptance.kind === "check") needed.add(acceptance.check);
        }
        names = needed.size ? [...needed] : [...new Set([...Object.keys(packageProfile), ...Object.keys(session.profile)])];
      }
      if (!names.length) return fail("This project has no checks Lether could find. Name the command in a task's acceptance (kind command) and run it with shell.");
      const lines: string[] = [];
      let failed = false;
      for (const name of names) {
        const resolved = commandFor(name);
        if (!resolved) {
          failed = true;
          lines.push(`${name}: unknown check. Known: ${Object.keys(session.profile).join(", ") || "none"}.`);
          continue;
        }
        const { command, scope, cwd } = resolved;
        const where = scope === "." ? "" : ` in ${scope}`;
        const tree = await session.tree(true);
        const cached = session.evidence.fresh(name, scope, tree);
        if (cached) {
          lines.push(`${name}${where}: passed (${cached.summary}) — ${cached.id}, already run on these files.`);
          continue;
        }
        const result = await workbench.run("bash", ["-c", command], { cwd, timeoutMs: 600_000, ...(signal ? { signal } : {}) });
        session.touched();
        const after = await session.tree(true);
        const evidence = session.evidence.record({
          check: name, scope, tree, exit: result.exit, summary: summarise(result.output, result.exit),
          durationMs: result.durationMs, ...(result.log ? { log: result.log } : {}),
        });
        if (result.exit === 0) {
          lines.push(after === tree
            ? `${name}${where}: passed (${evidence.summary}) — ${evidence.id}.`
            : `${name}${where}: passed (${evidence.summary}), but the check changed files, so ${evidence.id} does not cover the tree as it is now. Run verify again.`);
          if (after !== tree) failed = true;
        } else {
          failed = true;
          lines.push(`${name}${where}: FAILED (${evidence.summary}) — ${evidence.id}.\n$ ${command}\n${result.output.trimEnd()}${result.log ? `\nFull output: ${result.log}` : ""}`);
        }
      }
      return failed ? fail(lines.join("\n")) : ok(lines.join("\n"));
    },
  };
}

export function messageTool(session: Session, thread: LetherThread): ZodLetherTool<{ to: string; body: string; re?: string; expects?: "reply" }> {
  return {
    name: "message",
    description: "Send a message to another thread in this session: a thread id from <threads>, `parent`, or `children`. Set `re` to the id of the message you are answering. Set `expects` to `reply` when you need an answer before you can go on. The host writes the header, so say only what you mean in `body`.",
    inputSchema: z.object({
      to: z.string().describe("A thread id such as th_2, or parent, or children."),
      body: z.string(),
      re: z.string().optional().describe("The id of the message this answers, such as m_3."),
      expects: z.literal("reply").optional(),
    }),
    kind: "internal",
    async run(input) {
      try {
        const sent = await session.threads.send(thread.id, { to: input.to, body: input.body, ...(input.re ? { re: input.re } : {}), ...(input.expects ? { expects: input.expects } : {}) });
        for (const message of sent) await session.hooks.emit("ThreadMessage", { thread: thread.id, message });
        return ok(sent.map((message) => `Sent ${message.id} to ${message.to}${message.deliveredAt ? "" : " (it will be read when that thread next runs)"}.`).join("\n"));
      } catch (cause) {
        if (cause instanceof ThreadError) return fail(cause.message);
        throw cause;
      }
    },
  };
}

/** Acceptance text for a task, for reports. */
export function acceptanceText(task: { accept: ReadonlyArray<Parameters<typeof describeAcceptance>[0]> }): string {
  return task.accept.map(describeAcceptance).join(", ") || "none";
}
