/**
 * The tools a Lether thread works with: read, write, edit, glob, grep, shell,
 * tasks, verify and message.
 */
import { z } from "zod";
import { recogniseCheck, summarise } from "./evidence.js";
import type { LetherTool, ToolOutput } from "./gateway.js";
import { describeAcceptance, type LedgerOp } from "./ledger.js";
import { matchPath } from "./permissions.js";
import type { Session } from "./session.js";
import { ThreadError, type LetherThread } from "./threads.js";
import { hashContent, type HostWorkbench } from "./workbench.js";

const ok = (text: string): ToolOutput => ({ ok: true, text });
const fail = (text: string): ToolOutput => ({ ok: false, text });

function numbered(lines: ReadonlyArray<string>, first: number): string {
  const width = String(first + lines.length - 1).length;
  return lines.map((line, index) => `${String(first + index).padStart(width)}\t${line}`).join("\n");
}

const READ_MAX_LINES = 2000;

export function readTool(session: Session, thread: LetherThread): LetherTool<{ path: string; offset?: number; limit?: number }> {
  const workbench = session.workbenchFor(thread);
  return {
    name: "read",
    description: "Read a text file in the project. Returns numbered lines. Use offset and limit for a large file. A file must be read before it can be edited.",
    inputSchema: z.object({
      path: z.string().describe("Path relative to the project root or the working directory."),
      offset: z.number().int().min(1).optional().describe("First line to return, from 1."),
      limit: z.number().int().min(1).optional().describe(`Most lines to return. Default ${READ_MAX_LINES}.`),
    }),
    kind: "read",
    describe: (input) => ({ paths: [workbench.relative(input.path)] }),
    async run(input) {
      const path = workbench.relative(input.path);
      if (!(await workbench.exists(input.path))) return fail(`${path} does not exist.`);
      let content: string;
      try {
        content = await workbench.readFile(input.path);
      } catch (cause) {
        return fail(`${path} could not be read: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
      if (content.includes("\u0000")) return fail(`${path} is a binary file.`);
      session.noteRead(path, hashContent(content));
      const lines = content.split("\n");
      const first = input.offset ?? 1;
      const slice = lines.slice(first - 1, first - 1 + (input.limit ?? READ_MAX_LINES));
      if (!slice.length) return ok(`${path} has ${lines.length} lines; nothing at line ${first}.`);
      const last = first + slice.length - 1;
      const note = last < lines.length || first > 1 ? `\n(lines ${first}-${last} of ${lines.length})` : "";
      return ok(`${numbered(slice, first)}${note}`);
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

export function writeTool(session: Session, thread: LetherThread): LetherTool<{ path: string; content: string }> {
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
      return ok(`${existed ? "Replaced" : "Created"} ${path} (${input.content.split("\n").length} lines).`);
    },
  };
}

export function editTool(session: Session, thread: LetherThread): LetherTool<{ path: string; old: string; new: string; all?: boolean }> {
  const workbench = session.workbenchFor(thread);
  return {
    name: "edit",
    description: "Replace exact text in a file you have read. `old` must match the file exactly and occur once, unless `all` is true.",
    inputSchema: z.object({
      path: z.string(),
      old: z.string().describe("The exact text to replace, with enough context to be unique."),
      new: z.string().describe("The text to put in its place."),
      all: z.boolean().optional().describe("Replace every occurrence."),
    }),
    kind: "edit",
    describe: (input) => ({ paths: [workbench.relative(input.path)] }),
    async run(input) {
      const path = workbench.relative(input.path);
      if (!(await workbench.exists(input.path))) return fail(`${path} does not exist. Use write to create it.`);
      const stale = await staleRead(session, workbench, path, input.path);
      if (stale) return fail(stale);
      if (input.old === input.new) return fail("`old` and `new` are the same.");
      if (!input.old) return fail("`old` is empty. Use write to create or replace a whole file.");
      const content = await workbench.readFile(input.path);
      const count = content.split(input.old).length - 1;
      if (count === 0) return fail(`\`old\` was not found in ${path}. It must match exactly, including whitespace.`);
      if (count > 1 && !input.all) return fail(`\`old\` occurs ${count} times in ${path}. Add context to make it unique, or set all.`);
      const next = input.all ? content.split(input.old).join(input.new) : content.replace(input.old, () => input.new);
      await workbench.writeFile(input.path, next);
      session.noteRead(path, hashContent(next));
      session.touched();
      await session.hooks.emit("FileChanged", { thread: thread.id, tool: "edit", path });
      const line = content.slice(0, content.indexOf(input.old)).split("\n").length;
      return ok(`Edited ${path} at line ${line}${count > 1 ? ` and ${count - 1} more place${count > 2 ? "s" : ""}` : ""}.`);
    },
  };
}

export function globTool(session: Session, thread: LetherThread): LetherTool<{ pattern: string }> {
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
  };
}

export function grepTool(session: Session, thread: LetherThread): LetherTool<{ pattern: string; path?: string; glob?: string; context?: number; ignoreCase?: boolean }> {
  const workbench = session.workbenchFor(thread);
  return {
    name: "grep",
    description: "Search file contents with a regular expression. Returns `path:line:text`. Narrow with `path` (a directory or file) or `glob` (such as `*.ts`).",
    inputSchema: z.object({
      pattern: z.string().describe("A regular expression."),
      path: z.string().optional(),
      glob: z.string().optional(),
      context: z.number().int().min(0).max(10).optional().describe("Lines to show around each match."),
      ignoreCase: z.boolean().optional(),
    }),
    kind: "read",
    describe: (input) => (input.path ? { paths: [workbench.relative(input.path)] } : {}),
    async run(input, signal) {
      const target = input.path ? workbench.relative(input.path) : ".";
      const args = ["--line-number", "--no-heading", "--color", "never", "--max-columns", "300", "--max-count", "50"];
      if (input.ignoreCase) args.push("--ignore-case");
      if (input.context) args.push("--context", String(input.context));
      if (input.glob) args.push("--glob", input.glob);
      args.push("-e", input.pattern, "--", target);
      let result = await workbench.run("rg", args, { cwd: ".", maxOutput: 16_000, ...(signal ? { signal } : {}) });
      if (result.exit === 127) {
        const fallback = ["-rnE", ...(input.ignoreCase ? ["-i"] : []), ...(input.glob ? [`--include=${input.glob}`] : []), "--exclude-dir=.git", "--exclude-dir=node_modules", "-e", input.pattern, "--", target];
        result = await workbench.run("grep", fallback, { cwd: ".", maxOutput: 16_000, ...(signal ? { signal } : {}) });
      }
      if (result.exit === 1 && !result.output.trim()) return ok(`No matches for ${input.pattern}.`);
      if (result.exit > 1) return fail(result.output.trim() || `The search failed with exit ${result.exit}.`);
      return ok(result.output.trimEnd());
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

export function shellTool(session: Session, thread: LetherThread): LetherTool<{ command: string; timeoutMs?: number }> {
  const workbench = session.workbenchFor(thread);
  return {
    name: "shell",
    description: "Run a shell command in the project. The working directory carries over between calls. Long output is cut in the middle; the full text is kept in a log file whose path is returned.",
    inputSchema: z.object({
      command: z.string(),
      timeoutMs: z.number().int().min(1000).max(1_800_000).optional().describe("Default 120000."),
    }),
    kind: "shell",
    describe: (input) => ({ command: input.command }),
    async run(input, signal) {
      const command = input.command.trim();
      const scope = workbench.cwd;
      const check = recogniseCheck(session.profile, command);
      const counts = check !== undefined || (scope === "." && acceptanceCommands(session).has(command));
      const before = counts ? await session.tree(true) : undefined;
      const cwdBefore = workbench.cwd;
      const result = await workbench.exec(command, { ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {}), ...(signal ? { signal } : {}) });
      session.touched();
      if (workbench.cwd !== cwdBefore) await session.hooks.emit("CwdChanged", { thread: thread.id, cwd: workbench.cwd });

      const notes: string[] = [];
      if (before !== undefined && !result.timedOut) {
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

export function tasksTool(session: Session, thread: LetherThread): LetherTool<{ revision: number; ops: Array<z.infer<typeof opSchema>> }> {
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
      const result = await session.ledger.apply(input.ops as LedgerOp[], input.revision, thread.id);
      if (!result.ok) return fail(`${result.error}\nNothing was changed.\n${await view()}`);
      for (const id of result.added ?? []) await session.hooks.emit("TaskCreated", { thread: thread.id, task: session.ledger.get(id) });
      for (const op of input.ops) if (op.op === "complete") await session.hooks.emit("TaskCompleted", { thread: thread.id, task: session.ledger.get(op.id) });
      return ok(`${result.added?.length ? `Added ${result.added.join(", ")}.\n` : ""}${await view()}`);
    },
  };
}

export function verifyTool(session: Session, thread: LetherThread): LetherTool<{ checks?: string[]; scope?: string }> {
  const workbench = session.workbenchFor(thread);
  return {
    name: "verify",
    description: "Run the project's checks (the names in <location>, such as test and typecheck) against the files as they are now, and record the result as evidence. With no arguments it runs what your open tasks need. A check that already passed on the same files is not run again.",
    inputSchema: z.object({
      checks: z.array(z.string()).optional().describe("Check names. Default: what open tasks need, or every check the project has."),
      scope: z.string().optional().describe("Package directory relative to the project root. Default the root."),
    }),
    kind: "shell",
    describe: (input) => {
      const names = input.checks?.length ? input.checks : Object.keys(session.profile);
      return { tool: "shell", command: names.map((name) => session.profile[name] ?? name).join(" && ") || "true" };
    },
    async run(input, signal) {
      const scope = input.scope ? workbench.relative(input.scope, ".") : ".";
      let names = input.checks ?? [];
      if (!names.length) {
        const needed = new Set<string>();
        for (const task of session.ledger.open(thread.depth === 0 ? undefined : thread.id)) {
          for (const acceptance of task.accept) if (acceptance.kind === "check") needed.add(acceptance.check);
        }
        names = needed.size ? [...needed] : Object.keys(session.profile);
      }
      if (!names.length) return fail("This project has no checks Lether could find. Name the command in a task's acceptance (kind command) and run it with shell.");
      const lines: string[] = [];
      let failed = false;
      for (const name of names) {
        const command = session.profile[name];
        if (!command) {
          failed = true;
          lines.push(`${name}: unknown check. Known: ${Object.keys(session.profile).join(", ") || "none"}.`);
          continue;
        }
        const tree = await session.tree(true);
        const cached = session.evidence.fresh(name, scope, tree);
        if (cached) {
          lines.push(`${name}: passed (${cached.summary}) — ${cached.id}, already run on these files.`);
          continue;
        }
        const result = await workbench.run("bash", ["-c", command], { cwd: scope, timeoutMs: 600_000, ...(signal ? { signal } : {}) });
        session.touched();
        const after = await session.tree(true);
        const evidence = session.evidence.record({
          check: name, scope, tree, exit: result.exit, summary: summarise(result.output, result.exit),
          durationMs: result.durationMs, ...(result.log ? { log: result.log } : {}),
        });
        if (result.exit === 0) {
          lines.push(after === tree
            ? `${name}: passed (${evidence.summary}) — ${evidence.id}.`
            : `${name}: passed (${evidence.summary}), but the check changed files, so ${evidence.id} does not cover the tree as it is now. Run verify again.`);
          if (after !== tree) failed = true;
        } else {
          failed = true;
          lines.push(`${name}: FAILED (${evidence.summary}) — ${evidence.id}.\n$ ${command}\n${result.output.trimEnd()}${result.log ? `\nFull output: ${result.log}` : ""}`);
        }
      }
      return failed ? fail(lines.join("\n")) : ok(lines.join("\n"));
    },
  };
}

export function messageTool(session: Session, thread: LetherThread): LetherTool<{ to: string; body: string; re?: string; expects?: "reply" }> {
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
