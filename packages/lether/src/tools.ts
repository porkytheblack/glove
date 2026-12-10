/**
 * The tools a Lether thread works with: read, write, edit, glob, grep, shell,
 * tasks, verify, message, ask and submit_review.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { unifiedDiff } from "./diff.js";
import { SCRIPT_CHECKS, detectCheckProfile, recogniseCheck, summarise } from "./evidence.js";
import { unlessAborted, type ToolOutput, type ZodLetherTool } from "./gateway.js";
import { describeAcceptance, type Acceptance, type LedgerOp } from "./ledger.js";
import { matchPath, splitCommand } from "./permissions.js";
import { isOutputFilter, literalWord } from "./shellread.js";
import type { Session } from "./session.js";
import { ThreadError, type LetherThread } from "./threads.js";
import { hashContent, type HostWorkbench, type JobRead } from "./workbench.js";
import type { NotificationKind } from "./hooks.js";
import { IMAGES_PER_CALL, IMAGE_MAX_EDGE, describeImage, prepareImage, sniffImage, type ImageInfo } from "./vision.js";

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
      // Only a model that takes images is told it can look at them.
      ...(session.visionFor(thread)
        ? [`PNG, JPEG, GIF and WebP images are shown to you as images (downscaled to at most ${IMAGE_MAX_EDGE} px on the long edge, up to ${IMAGES_PER_CALL} per call): read screenshots, rendered pages and diagrams to look at them, several in one call to compare them.`]
        : []),
    ].join(" "),
    inputSchema: z.object({
      path: rangeSchema.shape.path.optional(),
      offset: rangeSchema.shape.offset,
      limit: rangeSchema.shape.limit,
      files: z.array(rangeSchema).max(20).optional().describe("Several files or ranges, read in order (a path string is enough for a whole file)."),
    }),
    kind: "read",
    normalize: (raw) => {
      if (!raw || typeof raw !== "object") return raw;
      const input = { ...(raw as Record<string, unknown>) };
      // A bare path or a list of paths means the same as { path } entries.
      if (typeof input.files === "string") input.files = [input.files];
      if (Array.isArray(input.files)) input.files = input.files.map((item) => (typeof item === "string" ? { path: item } : item));
      if (Array.isArray(input.path)) { input.files = [...(Array.isArray(input.files) ? input.files : []), ...input.path.map((item) => (typeof item === "string" ? { path: item } : item))]; delete input.path; }
      return input;
    },
    shape: `{"path":"a.ts"} or {"files":["a.ts",{"path":"b.ts","offset":40,"limit":80}]}`,
    // A link is decided as the file it leads to as well: `notes.txt` linked to `.env` is a read of `.env`.
    describe: (input) => ({ paths: [...new Set(readItems(input).flatMap((item) => workbench.readPaths(item.path)))] }),
    async run(input) {
      const items = readItems(input);
      if (!items.length) return fail("Give path, or files with at least one entry.");
      const sections: string[] = [];
      const read: string[] = [];
      const label = symbolLabeller(session);
      let budget = READ_BUDGET;
      let allOk = true;
      let attachedHere = 0;
      for (const item of items) {
        const path = workbench.readRelative(item.path);
        const failed = (text: string) => { allOk = false; sections.push(items.length > 1 ? `==> ${path} <==\n${text}` : text); };
        if (budget <= 0) { failed("Not read: this call's output budget is used up. Read it in another call."); continue; }
        if (!(await workbench.exists(item.path))) { failed(`${path} does not exist.`); continue; }
        let bytes: Buffer;
        try {
          bytes = await workbench.readBytes(item.path);
        } catch (cause) {
          failed(`${path} could not be read: ${cause instanceof Error ? cause.message : String(cause)}`);
          continue;
        }
        // What a file is comes from its bytes, not its name: a .png of text is text.
        const image = sniffImage(bytes);
        if (image) {
          const shown = await imageRead(session, thread, path, bytes, image, attachedHere);
          attachedHere += shown.attached;
          read.push(shown.summary);
          if (shown.ok) sections.push(items.length > 1 ? `==> ${path} <==\n${shown.text}` : shown.text);
          else failed(shown.text);
          continue;
        }
        const content = bytes.toString("utf8");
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

/**
 * A read of an image: its description always; the image itself attached to
 * the thread's next model calls when the model takes images and the bounds
 * allow. The bytes never enter the result, so events and stored sessions
 * hold only text.
 */
async function imageRead(
  session: Session,
  thread: LetherThread,
  path: string,
  bytes: Buffer,
  image: ImageInfo,
  attachedInCall: number,
): Promise<{ ok: boolean; text: string; summary: string; attached: number }> {
  const described = `${path}: ${describeImage(image, bytes.length)}.`;
  session.noteFocus(path);
  if (!session.visionFor(thread)) {
    return {
      ok: true,
      text: `${described} The model this thread runs on cannot be shown images. To check it, measure it with a script (dimensions, pixel colours, text extracted with a tool), or inspect the source it was rendered from.`,
      summary: `${path} (image, not shown)`,
      attached: 0,
    };
  }
  const shelf = session.imageShelf(thread.id);
  const refused = (why: string) => ({ ok: false, text: `${described} Not shown. ${why}`, summary: `${path} (image, not shown)`, attached: 0 });
  // An unchanged image that is still shown: nothing new to send, and it stays for a full stay again.
  const hash = createHash("sha256").update(bytes).digest("hex");
  const still = shelf.refresh(path, hash);
  if (still) {
    return {
      ok: true,
      text: `${described} Shown to you as ${still.id} in <images> already, and the file has not changed since, so it is not sent again.`,
      summary: `${path} (image already shown)`,
      attached: 0,
    };
  }
  if (attachedInCall >= IMAGES_PER_CALL) return refused(`One read call shows at most ${IMAGES_PER_CALL} images. Read it in another call.`);
  const allowance = session.imageAllowance;
  if (shelf.shownSince(session.mutations) >= allowance) {
    return refused(`You have been shown ${allowance} images since anything last changed, the most Lether shows without a change. Reading it again will not show it. Work from what you have seen, or check this one with a script; after you change a file or run a command, images are shown again.`);
  }
  const prepared = await prepareImage(bytes, image, await session.imageResizer());
  if (typeof prepared === "string") return refused(prepared);
  const attached = shelf.add({
    path,
    hash,
    mediaType: prepared.mediaType,
    data: prepared.data.toString("base64"),
    width: prepared.width,
    height: prepared.height,
    originalWidth: prepared.originalWidth,
    originalHeight: prepared.originalHeight,
  });
  const sent = prepared.resized
    ? `downscaled from ${prepared.originalWidth}x${prepared.originalHeight} to ${prepared.width}x${prepared.height} px, ${prepared.data.length} bytes ${prepared.mediaType}`
    : `sent as it is, ${prepared.width}x${prepared.height} px`;
  return {
    ok: true,
    text: `${described} Shown to you as ${attached.id} in <images> after the tool results (${sent}).`,
    summary: `${path} (image ${prepared.width}x${prepared.height} shown)`,
    attached: 1,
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
    describe: (input) => ({ paths: workbench.decisionPaths(input.path) }),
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
      return typeof items === "string" ? {} : { paths: [...new Set(items.flatMap((item) => workbench.decisionPaths(item.path)))] };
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
    normalize: (raw) => {
      if (!raw || typeof raw !== "object") return raw;
      const input = { ...(raw as Record<string, unknown>) };
      if (Array.isArray(input.pattern)) { input.patterns = [...(Array.isArray(input.patterns) ? input.patterns : []), ...input.pattern]; delete input.pattern; }
      if (typeof input.patterns === "string") input.patterns = [input.patterns];
      return input;
    },
    // The read rules govern what it may open: `deny: ["read(*.pem)"]` holds for grep too.
    describe: (input) => (input.path ? { paths: workbench.decisionPaths(input.path), tool: "read" } : { tool: "read" }),
    async run(input, signal) {
      const patterns = [...(input.pattern !== undefined ? [input.pattern] : []), ...(input.patterns ?? [])];
      if (!patterns.length) return fail("Give pattern, or patterns with at least one entry.");
      const target = input.path ? workbench.relative(input.path) : ".";
      const maxOutput = Math.max(3000, Math.floor(16_000 / patterns.length));
      const sections: string[] = [];
      const counts: string[] = [];
      let allOk = true;
      // A search opens every file under its path. When the read rules refuse some of them, it
      // searches the others by name instead, so a denied file is never opened.
      const scope = await searchScope(session, thread, workbench, target, input.glob, signal);
      if (typeof scope === "string") return fail(scope);
      for (const pattern of patterns) {
        const args = ["--line-number", "--no-heading", "--color", "never", "--max-columns", "300", "--max-count", "50"];
        if (input.ignoreCase) args.push("--ignore-case");
        if (input.context) args.push("--context", String(input.context));
        if (input.glob && !scope.files) args.push("--glob", input.glob);
        // Named files are searched with a file name on each line, as a directory search prints them.
        args.push(...(scope.files ? ["--with-filename"] : []), "-e", pattern, "--", ...(scope.files ?? [target]));
        let result = scope.files?.length === 0
          ? { exit: 1, output: "", truncated: false, durationMs: 0, timedOut: false }
          : await workbench.run("rg", args, { cwd: ".", maxOutput, ...(signal ? { signal } : {}) });
        if (result.exit === 127) {
          const files = scope.files ?? (await listedUnder(session, thread, workbench, target, input.glob));
          if (typeof files === "string") return fail(files);
          const fallback = ["-nHE", ...(input.ignoreCase ? ["-i"] : []), "-e", pattern, "--", ...files];
          result = files.length ? await workbench.run("grep", fallback, { cwd: ".", maxOutput, ...(signal ? { signal } : {}) }) : { exit: 1, output: "", truncated: false, durationMs: 0, timedOut: false };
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
      const left = scope.left ? `\n(${scope.left} file${scope.left === 1 ? "" : "s"} the read rules deny ${scope.left === 1 ? "was" : "were"} not searched.)` : "";
      return { ok: allOk, text: sections.join("\n\n") + left, summary: `grep ${counts.join("; ")}` };
    },
  };
}

/** Most files a search names one by one when the read rules leave some out. */
const SEARCH_FILE_LIMIT = 2000;

/** Whether the read rules let this thread open a path (a file a search would open). */
function readable(session: Session, thread: LetherThread, path: string): boolean {
  return session.policyFor(thread).decide({ tool: "read", kind: "read", paths: [path], via: "grep" }).decision === "allow";
}

/**
 * What a search of `target` may open: everything (`files` absent) when the read rules allow
 * every file ripgrep would open there, otherwise the files they allow, by name. A string is
 * why the search cannot be made.
 */
async function searchScope(session: Session, thread: LetherThread, workbench: HostWorkbench, target: string, glob: string | undefined, signal?: AbortSignal): Promise<{ files?: string[]; left?: number } | string> {
  const listed = await workbench.run("rg", ["--files", "--color", "never", ...(glob ? ["--glob", glob] : []), "--", target], { cwd: ".", maxOutput: 4_000_000, ...(signal ? { signal } : {}) });
  if (listed.exit === 127) return {};
  if (listed.truncated) return `Too many files under ${target} to check against the read rules; give a narrower path or glob.`;
  const files = listed.output.split("\n").map((line) => line.trim().replace(/^\.\//, "")).filter(Boolean);
  const allowed = files.filter((file) => readable(session, thread, file));
  if (allowed.length === files.length) return {};
  if (allowed.length > SEARCH_FILE_LIMIT) return `The read rules leave out some files under ${target}, and ${allowed.length} others are too many to name; give a narrower path or glob.`;
  return { files: allowed, left: files.length - allowed.length };
}

/** Files under `target` the read rules allow, for a search without ripgrep. */
async function listedUnder(session: Session, thread: LetherThread, workbench: HostWorkbench, target: string, glob: string | undefined): Promise<string[] | string> {
  const under = (await workbench.listFiles()).filter((file) => (target === "." || file === target || file.startsWith(`${target}/`)) && (!glob || matchPath(glob, file)));
  const allowed = under.filter((file) => readable(session, thread, file));
  return allowed.length > SEARCH_FILE_LIMIT ? `Too many files under ${target} to search without ripgrep; give a narrower path or glob.` : allowed;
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

/** Commands whose job a Lether tool does better: the model is pointed at it when one is refused. */
const INSPECTION_WORDS = new Set(["ls", "cat", "head", "tail", "find", "grep", "rg", "wc", "tree", "sed", "awk", "git", "cd", "pwd", "stat", "file", "less", "more"]);

/** The check a refused command amounts to, modulo plumbing and the usual script runners, and where. */
export function checkBehind(session: Session, workbench: HostWorkbench, command: string): { check: string; scope: string } | undefined {
  const { parts, operators, opaque } = splitCommand(command);
  if (opaque) return undefined;
  let scope = workbench.cwd;
  const rest = parts.filter((part, index) => !(operators[index] === "|" && isOutputFilter(part.words)));
  // `cd packages/x && npm test`: the check, run in that package.
  if (rest.length === 2 && rest[0]!.words[0] === "cd" && rest[0]!.words.length === 2) {
    const dir = literalWord(rest[0]!.words[1]!);
    if (dir === undefined) return undefined;
    try { scope = workbench.relative(dir, workbench.cwd); } catch { return undefined; }
    rest.shift();
  }
  if (rest.length !== 1 || rest[0]!.assignments.length) return undefined;
  const words = rest[0]!.words.map(literalWord);
  if (words.some((word) => word === undefined)) return undefined;
  const line = (words as string[]).join(" ");
  const direct = recogniseCheck(session.profile, line);
  if (direct) return { check: direct, scope };
  // npm test, pnpm test, yarn test, npm run test, npm t: the package's own script.
  const runner = /^(npm|pnpm|yarn|bun)(?: run(?:-script)?)? (\S+)$/.exec(line) ?? /^(npm) (t)$/.exec(line);
  if (!runner) return undefined;
  const script = runner[2] === "t" ? "test" : runner[2]!;
  const entry = SCRIPT_CHECKS.find(([, scripts]) => scripts.includes(script));
  if (!entry) return undefined;
  const [check] = entry;
  const expected = session.profile[check];
  if (!expected) return undefined;
  let scripts: Record<string, string> = {};
  try { scripts = (JSON.parse(readFileSync(join(workbench.root, scope, "package.json"), "utf8")) as { scripts?: Record<string, string> }).scripts ?? {}; } catch { return undefined; }
  const body = scripts[script];
  if (body === undefined) return undefined;
  const same = (a: string, b: string) => a.trim().replace(/\s+/g, " ") === b.trim().replace(/\s+/g, " ");
  // The check is this script when the profile runs it, or runs what it says.
  if (same(expected, body) || new RegExp(`^(npm|pnpm|yarn|bun)(?: run)? ${script.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`).test(expected.trim())) return { check, scope };
  return undefined;
}

/** What to tell a model whose shell command was refused, when a tool does the job. */
function shellRefusalHint(session: Session, workbench: HostWorkbench, command: string): string | undefined {
  const check = checkBehind(session, workbench, command);
  if (check) {
    const input = { checks: [check.check], ...(check.scope !== "." ? { scope: check.scope } : {}) };
    return `This is the project's ${check.check} check: run verify ${JSON.stringify(input)} instead. It is allowed, and its result is recorded as evidence.`;
  }
  const first = splitCommand(command).parts[0]?.words[0];
  if (first && INSPECTION_WORDS.has(first)) return "Use read, glob and grep to look at files; ls, cat, grep, find and git status/diff/log run without asking when every part of the line does, so run the refused part on its own or leave it out.";
  return undefined;
}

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
    refusalHint: (input) => (input.command ? shellRefusalHint(session, workbench, input.command) : undefined),
    describe: (input) => {
      const command = target(input);
      // Where it runs: read-only commands are decided as reads of paths relative to it.
      const where = { cwd: workbench.cwd, root: workbench.root, env: workbench.sessionEnvironment() };
      if (input.command !== undefined) return { command, ...where };
      // Reading or stopping a running job starts nothing: the command was allowed or approved when it
      // started, so asking again would ask a person twice about one command. A deny rule that now
      // covers the command still holds.
      const verdict = session.policyFor(thread).decide({ tool: "shell", kind: "shell", command, ...where });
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
  z.object({ kind: z.literal("check"), check: z.string().describe("A check name from <location>, such as test."), scope: z.string().optional() }),
  z.object({ kind: z.literal("command"), command: z.string().describe("Must exit 0; the shell rules must allow it.") }),
  z.object({ kind: z.literal("review") }),
  z.object({ kind: z.literal("stated"), statement: z.string().describe("What done means, when nothing can check it.") }),
]);

const taskId = z.string().describe("T1 (or 1)");

const opSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("add"), title: z.string(), detail: z.string().optional(),
    dependsOn: z.array(z.string()).optional().describe("Ids, or the id-to-be of a task added earlier in this call."),
    accept: z.array(acceptanceSchema).optional().describe("Default: the test check."),
    start: z.boolean().optional(),
  }),
  z.object({ op: z.literal("start"), id: taskId }),
  z.object({ op: z.literal("complete"), id: taskId }),
  z.object({ op: z.literal("block"), id: taskId, reason: z.string(), question: z.string().optional() }),
  z.object({ op: z.literal("cancel"), id: taskId, reason: z.string() }),
  z.object({ op: z.literal("note"), id: taskId, note: z.string() }),
  z.object({ op: z.literal("reorder"), order: z.array(z.string()).describe("Ids to put first, in order.") }),
]);

type TaskOp = z.infer<typeof opSchema>;

/** `1`, `"1"`, `t1` as `T1`; anything else as it was. */
function asTaskId(value: unknown): unknown {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return String(value);
  if (typeof value === "string" && /^[tT]\d+$/.test(value.trim())) return `T${value.trim().slice(1)}`;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return value.trim();
  return value;
}

/** An acceptance criterion as models write it, in the schema's form when that is unambiguous. */
function asAcceptance(value: unknown, checks: ReadonlyArray<string>): unknown {
  if (typeof value === "string") return checks.includes(value) ? { kind: "check", check: value } : value;
  if (!value || typeof value !== "object" || "kind" in value) return value;
  const item = value as Record<string, unknown>;
  const kinds = ["check", "command", "statement"].filter((key) => typeof item[key] === "string");
  if (kinds.length !== 1) return value;
  return { kind: kinds[0] === "statement" ? "stated" : kinds[0], ...item };
}

/** Task operations as models send them, in the schema's form where only one reading is possible. */
function normalizeTasks(raw: unknown, checks: ReadonlyArray<string>): unknown {
  if (!raw || typeof raw !== "object") return raw;
  const input = { ...(raw as Record<string, unknown>) };
  // Operations sent as a JSON string.
  if (typeof input.ops === "string") {
    try { input.ops = JSON.parse(input.ops); } catch { return input; }
  }
  if (input.ops && !Array.isArray(input.ops) && typeof input.ops === "object") input.ops = [input.ops];
  if (typeof input.revision === "string" && /^\d+$/.test(input.revision)) input.revision = Number(input.revision);
  if (!Array.isArray(input.ops)) return input;
  input.ops = input.ops.map((entry) => {
    if (!entry || typeof entry !== "object") return entry;
    const op = { ...(entry as Record<string, unknown>) };
    // An op named by its only possible kind: a title is an add, an id with just a note is a note.
    if (op.op === undefined && typeof op.title === "string" && op.id === undefined) op.op = "add";
    else if (op.op === undefined && op.id !== undefined && typeof op.note === "string" && op.reason === undefined) op.op = "note";
    if (op.id !== undefined) op.id = asTaskId(op.id);
    if (Array.isArray(op.dependsOn)) op.dependsOn = op.dependsOn.map(asTaskId);
    else if (op.dependsOn !== undefined && op.dependsOn !== null && typeof op.dependsOn !== "object") op.dependsOn = [asTaskId(op.dependsOn)];
    if (Array.isArray(op.order)) op.order = op.order.map(asTaskId);
    if (op.accept !== undefined && !Array.isArray(op.accept)) op.accept = [op.accept];
    if (Array.isArray(op.accept)) op.accept = op.accept.map((item) => asAcceptance(item, checks));
    return op;
  });
  return input;
}

/** The tasks input as offered to the model: one flat operation object. Validation is the zod union's. */
const TASKS_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    revision: { type: "integer" },
    ops: {
      type: "array",
      items: {
        type: "object",
        properties: {
          op: { type: "string", enum: ["add", "start", "complete", "block", "cancel", "note", "reorder"] },
          id: { type: "string", description: "start, complete, block, cancel, note: T1" },
          title: { type: "string", description: "add" },
          detail: { type: "string" },
          dependsOn: { type: "array", items: { type: "string" }, description: "add: ids, or the id-to-be of a task added earlier in this call" },
          accept: {
            type: "array",
            description: "add; default: the test check",
            items: {
              type: "object",
              properties: {
                kind: { type: "string", enum: ["check", "command", "review", "stated"] },
                check: { type: "string", description: "a check name from <location>" },
                scope: { type: "string" },
                command: { type: "string", description: "must exit 0 and be allowed by the rules" },
                statement: { type: "string" },
              },
              required: ["kind"],
            },
          },
          start: { type: "boolean", description: "add: start it now" },
          reason: { type: "string", description: "block, cancel" },
          question: { type: "string", description: "block" },
          note: { type: "string" },
          order: { type: "array", items: { type: "string" }, description: "reorder: ids to put first" },
        },
        required: ["op"],
      },
    },
  },
  required: ["revision", "ops"],
};

export interface TasksToolOptions {
  /**
   * Run checks through the gateway on the host's own initiative, as verify
   * would, so `complete` can produce the evidence it needs. Absent: a
   * completion without evidence is refused.
   */
  runChecks?: (checks: { checks: string[]; scope?: string }) => Promise<ToolOutput | undefined>;
}

export function tasksTool(session: Session, thread: LetherThread, options: TasksToolOptions = {}): ZodLetherTool<{ revision: number; ops: TaskOp[] }> {
  const view = () => session.ledger.render(thread.depth === 0 ? undefined : thread.id);
  const workbench = session.workbenchFor(thread);

  /** Bare numbers as task ids: the id, or the position among this call's adds, whichever is unambiguous. */
  const resolveIds = (ops: TaskOp[]): string | undefined => {
    const existing = new Set(session.ledger.tasks.map((task) => task.id));
    const next = Number(session.ledger.nextTaskId.slice(1));
    let adds = 0;
    const resolve = (ref: string, where: string, addsBefore: number): string | { error: string } => {
      if (!/^\d+$/.test(ref)) return ref;
      const n = Number(ref);
      const byId = existing.has(`T${n}`) || (n >= next && n < next + addsBefore) ? `T${n}` : undefined;
      const byPosition = n >= 1 && n <= addsBefore ? `T${next + n - 1}` : undefined;
      if (byId && byPosition && byId !== byPosition) return { error: `${where}: "${ref}" could mean ${byId} or the ${n}${n === 1 ? "st" : n === 2 ? "nd" : n === 3 ? "rd" : "th"} task added in this call (${byPosition}). Write the id, such as ${byPosition}.` };
      return byId ?? byPosition ?? `T${n}`;
    };
    for (const [index, op] of ops.entries()) {
      const where = `op ${index + 1} (${op.op})`;
      if ("id" in op) {
        const id = resolve(op.id, where, adds);
        if (typeof id !== "string") return id.error;
        op.id = id;
      }
      if (op.op === "add") {
        const deps: string[] = [];
        for (const ref of op.dependsOn ?? []) {
          const id = resolve(ref, `${where}, dependsOn`, adds);
          if (typeof id !== "string") return id.error;
          deps.push(id);
        }
        if (op.dependsOn) op.dependsOn = deps;
        adds++;
      }
      if (op.op === "reorder") {
        const order: string[] = [];
        for (const ref of op.order) {
          const id = resolve(ref, `${where}, order`, adds);
          if (typeof id !== "string") return id.error;
          order.push(id);
        }
        op.order = order;
      }
    }
    return undefined;
  };

  /** A command acceptance is a check when it runs one; otherwise it must be a command the rules let run. */
  const settleCommands = (ops: TaskOp[]): string | undefined => {
    const names = Object.keys(session.profile);
    for (const [index, op] of ops.entries()) {
      if (op.op !== "add" || !op.accept) continue;
      for (const [at, acceptance] of op.accept.entries()) {
        if (acceptance.kind !== "command") continue;
        const check = checkBehind(session, workbench, acceptance.command);
        if (check) {
          op.accept[at] = { kind: "check", check: check.check, ...(check.scope !== "." ? { scope: check.scope } : {}) };
          continue;
        }
        const verdict = session.policyFor(thread).decide({ tool: "shell", kind: "shell", command: acceptance.command, cwd: ".", root: workbench.root });
        if (verdict.decision === "allow" || (verdict.decision === "ask" && session.approve)) continue;
        const instead = names.length ? `a named check from <location> ({"kind":"check","check":"${names[0]}"}${names.length > 1 ? `; checks: ${names.join(", ")}` : ""})` : "a command the rules allow";
        return `op ${index + 1} (add "${op.title.slice(0, 40)}"), accept[${at}]: the command \`${acceptance.command}\` could never run here (${verdict.reason}). Use ${instead}, or {"kind":"stated","statement":"…"} for what no machine can check.`;
      }
    }
    return undefined;
  };

  /** Run the checks a completion still needs, before the ledger is asked. A failure is returned for the model. */
  const verifyForCompletion = async (ops: TaskOp[]): Promise<string | undefined> => {
    if (!options.runChecks) return undefined;
    for (const op of ops) {
      if (op.op !== "complete") continue;
      const task = session.ledger.get(op.id);
      if (!task || (task.status !== "pending" && task.status !== "in_progress" && task.status !== "blocked")) continue;
      const missing = (await session.ledger.missing(task)).filter((acceptance): acceptance is Extract<Acceptance, { kind: "check" }> => acceptance.kind === "check");
      const scopes = [...new Set(missing.map((acceptance) => acceptance.scope))];
      for (const scope of scopes) {
        const checks = [...new Set(missing.filter((acceptance) => acceptance.scope === scope).map((acceptance) => acceptance.check))];
        const output = await options.runChecks({ checks, ...(scope !== undefined ? { scope } : {}) });
        if (output && !output.ok) return `${task.id} was not completed: the host ran its check and it did not pass.\n${output.text}`;
      }
    }
    return undefined;
  };

  return {
    name: "tasks",
    description: [
      "Change the task ledger: add, start, complete, block, cancel, note, reorder. Pass the revision from <tasks revision=\"N\">; operations in one call apply together or not at all, and may ride with other tool calls.",
      "A task is a unit of change whose acceptance passes once it is done, not a step such as investigating or reproducing. One task in progress at a time.",
      "complete runs the task's checks if they have not passed on the current files.",
    ].join(" "),
    inputSchema: z.object({ revision: z.number().int().min(0), ops: z.array(opSchema).min(1) }),
    shape: `{"revision":0,"ops":[{"op":"add","title":"…","accept":[{"kind":"check","check":"test"}],"start":true},{"op":"complete","id":"T1"}]}`,
    normalize: (raw) => normalizeTasks(raw, Object.keys(session.profile)),
    advertise: TASKS_SCHEMA,
    kind: "internal",
    async run(input) {
      const ops = input.ops.map((op) => ({ ...op })) as TaskOp[];
      const problem = resolveIds(ops) ?? settleCommands(ops);
      if (problem) return fail(`${problem}\nNothing was changed.\n${await view()}`);
      if (input.revision === session.ledger.revision) {
        const failed = await verifyForCompletion(ops);
        if (failed) return fail(`${failed}\nNothing was changed. Fix what fails, then complete it again.\n${await view()}`);
      }
      // TaskCompleted is raised by the ledger, before a completion is recorded, so a handler can veto it.
      const result = await session.ledger.apply(ops as LedgerOp[], input.revision, thread.id);
      if (!result.ok) return fail(`${result.error}\nNothing was changed.\n${await view()}`);
      for (const id of result.added ?? []) await session.hooks.emit("TaskCreated", { thread: thread.id, task: session.ledger.get(id) });
      for (const op of ops) if (op.op === "block" && op.question?.trim()) session.noteQuestion(thread.id, op.question.trim());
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
    async run(input, signal) {
      const question = input.question.trim();
      if (!session.ask) {
        session.noteQuestion(thread.id, question);
        return fail("Nobody is here to answer: this run has no user present. Block the task that depends on the answer with the tasks tool (op block, with this question as `question`), carry on with whatever does not depend on it, then end your turn. The question reaches the user in your report.");
      }
      await session.hooks.emit("Notification", { thread: thread.id, kind: "question" satisfies NotificationKind, question, ...(input.options ? { options: input.options } : {}) });
      // A stopped thread is not held by a question nobody answers.
      const answer = (await unlessAborted(session.ask({ thread: thread.id, question, ...(input.options?.length ? { options: input.options } : {}) }), signal ? AbortSignal.any([signal, session.ending.signal]) : session.ending.signal))?.trim();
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
    normalize: (raw) => {
      if (!raw || typeof raw !== "object") return raw;
      const input = { ...(raw as Record<string, unknown>) };
      if (typeof input.checks === "string") input.checks = [input.checks];
      if (input.checks === undefined && typeof input.check === "string") { input.checks = [input.check]; delete input.check; }
      return input;
    },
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
          if (own && session.policyFor(thread).decide({ tool: "shell", kind: "shell", command: own, cwd: runIn, root: workbench.root }).decision === "allow") return { command: own, scope: chosen, cwd: runIn };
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
