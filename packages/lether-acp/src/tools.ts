/**
 * How a Lether tool call looks in an editor: its ACP kind, a title a person
 * reads, the files it touches (so the editor can follow along) and, for
 * edits, the diff.
 *
 * Lether's event stream names the tool and carries its input as bounded,
 * redacted JSON (`tool.requested.input`, at most 4000 characters). When that
 * JSON was cut it no longer parses, and the call is shown by its tool name
 * alone.
 */
import { readFileSync, statSync } from "node:fs";
import type * as acp from "@agentclientprotocol/sdk";

/** What the adapter knows about a call before it runs. */
export interface CallView {
  title: string;
  kind: acp.ToolKind;
  /** Paths relative to the checkout (or the shell's directory), as the tool was given them. */
  paths: Array<{ path: string; line?: number }>;
  /** Edits the call asks for, per path, when it is an edit; whole content for a write. */
  edits?: Array<{ path: string; old: string; new: string; all?: boolean }>;
  write?: { path: string; content: string };
}

/** Lether's call kinds (from an approval) mapped onto ACP's. */
export function kindFromCallKind(kind: string): acp.ToolKind {
  switch (kind) {
    case "read": return "read";
    case "edit": return "edit";
    case "shell": return "execute";
    case "internal": return "think";
    default: return "other";
  }
}

const TOOL_KINDS: Record<string, acp.ToolKind> = {
  read: "read",
  glob: "search",
  grep: "search",
  code: "search",
  edit: "edit",
  write: "edit",
  shell: "execute",
  verify: "execute",
  execute_js: "execute",
  tasks: "think",
  message: "think",
  submit_review: "think",
  ask: "other",
  agent: "other",
  integrate: "edit",
};

export function toolKind(tool: string): acp.ToolKind {
  return TOOL_KINDS[tool] ?? "other";
}

/** Parse a call's input as the event stream carries it; undefined when it was cut or is not an object. */
export function parseInput(input: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(input);
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const clip = (text: string, max = 80): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

function list(names: string[], max = 3): string {
  const unique = [...new Set(names)];
  return unique.slice(0, max).join(", ") + (unique.length > max ? ` and ${unique.length - max} more` : "");
}

/** Title, kind, paths and edits for a call, from its tool name and (parsed) input. */
export function describeCall(tool: string, input: Record<string, unknown> | undefined): CallView {
  const kind = toolKind(tool);
  if (!input) return { title: tool, kind, paths: [] };
  switch (tool) {
    case "read": {
      const items: Array<{ path: string; line?: number }> = [];
      if (str(input.path)) items.push({ path: input.path as string, ...(num(input.offset) ? { line: num(input.offset)! } : {}) });
      if (Array.isArray(input.files)) {
        for (const file of input.files as Array<Record<string, unknown>>) {
          if (file && str(file.path)) items.push({ path: file.path as string, ...(num(file.offset) ? { line: num(file.offset)! } : {}) });
        }
      }
      return { title: items.length ? `Read ${list(items.map((item) => item.path))}` : "Read", kind, paths: items };
    }
    case "write": {
      const path = str(input.path);
      const content = str(input.content);
      return {
        title: path ? `Write ${path}` : "Write",
        kind,
        paths: path ? [{ path }] : [],
        ...(path !== undefined && content !== undefined ? { write: { path, content } } : {}),
      };
    }
    case "edit": {
      const edits: NonNullable<CallView["edits"]> = [];
      const top = str(input.path);
      if (top !== undefined && str(input.old) !== undefined && str(input.new) !== undefined) {
        edits.push({ path: top, old: input.old as string, new: input.new as string, ...(input.all === true ? { all: true } : {}) });
      }
      if (Array.isArray(input.edits)) {
        for (const edit of input.edits as Array<Record<string, unknown>>) {
          const path = str(edit?.path) ?? top;
          if (path !== undefined && str(edit?.old) !== undefined && str(edit?.new) !== undefined) {
            edits.push({ path, old: edit.old as string, new: edit.new as string, ...(edit.all === true ? { all: true } : {}) });
          }
        }
      }
      const paths = [...new Set(edits.map((edit) => edit.path))];
      if (!paths.length && top) paths.push(top);
      return { title: paths.length ? `Edit ${list(paths)}` : "Edit", kind, paths: paths.map((path) => ({ path })), ...(edits.length ? { edits } : {}) };
    }
    case "glob":
      return { title: str(input.pattern) ? `Find files matching ${clip(input.pattern as string)}` : "Find files", kind, paths: [] };
    case "grep": {
      const patterns = [...(str(input.pattern) !== undefined ? [input.pattern as string] : []), ...(Array.isArray(input.patterns) ? (input.patterns as unknown[]).filter((p): p is string => typeof p === "string") : [])];
      const where = str(input.path);
      return {
        title: `Search for ${patterns.length ? list(patterns.map((pattern) => clip(pattern, 40)), 2) : "text"}${where ? ` in ${where}` : ""}`,
        kind,
        paths: where ? [{ path: where }] : [],
      };
    }
    case "shell": {
      const command = str(input.command);
      const handle = str(input.handle);
      const service = str(input.service);
      let title: string;
      if (handle) title = input.kill === true ? `Stop ${handle}` : `Read output of ${handle}`;
      else if (service && !command) title = input.kill === true ? `Stop service ${service}` : `Read service ${service}`;
      else if (command) title = `${service ? `Start service ${service}: ` : "Run "}${clip(oneLine(command), 120)}`;
      else title = "Run a command";
      return { title, kind, paths: [] };
    }
    case "verify": {
      const checks = Array.isArray(input.checks) ? (input.checks as unknown[]).filter((c): c is string => typeof c === "string") : [];
      const scope = str(input.scope);
      return { title: `${checks.length ? `Verify: ${list(checks)}` : "Verify"}${scope ? ` in ${scope}` : ""}`, kind, paths: [] };
    }
    case "tasks":
      return { title: "Update the task list", kind, paths: [] };
    case "ask":
      return { title: str(input.question) ? `Ask: ${clip(oneLine(input.question as string), 100)}` : "Ask the user", kind, paths: [] };
    case "message":
      return { title: str(input.to) ? `Message ${input.to as string}` : "Message a thread", kind, paths: [] };
    case "agent": {
      const runs = Array.isArray(input.runs) ? (input.runs as Array<Record<string, unknown>>) : [];
      const names = runs.map((run) => str(run?.name) ?? str(run?.agent) ?? "self");
      if (runs.length) return { title: `Start ${runs.length === 1 ? "a thread" : `${runs.length} threads`}: ${list(names)}`, kind, paths: [] };
      if (Array.isArray(input.wait)) return { title: "Wait for threads", kind, paths: [] };
      if (Array.isArray(input.stop)) return { title: "Stop threads", kind, paths: [] };
      return { title: "Threads", kind, paths: [] };
    }
    case "integrate":
      return { title: str(input.thread) ? `Integrate the work of ${input.thread as string}` : "Integrate a thread's work", kind, paths: [] };
    default:
      return { title: tool, kind, paths: [] };
  }
}

/** The most a file may weigh for the adapter to read it for a diff. */
export const MAX_DIFF_BYTES = 1_000_000;

/** A file's text for a diff: null when it does not exist, undefined when it cannot or should not be read. */
export function readForDiff(absolute: string): string | null | undefined {
  try {
    const stat = statSync(absolute);
    if (!stat.isFile() || stat.size > MAX_DIFF_BYTES) return undefined;
    const text = readFileSync(absolute, "utf8");
    return text.includes("\u0000") ? undefined : text;
  } catch (cause) {
    return (cause as NodeJS.ErrnoException)?.code === "ENOENT" ? null : undefined;
  }
}

/** Apply edits the way Lether's edit tool does; undefined when one of them would not apply. */
export function applyEdits(text: string, edits: ReadonlyArray<{ old: string; new: string; all?: boolean }>): string | undefined {
  let content = text;
  for (const edit of edits) {
    if (!edit.old || edit.old === edit.new) return undefined;
    const count = content.split(edit.old).length - 1;
    if (count === 0 || (count > 1 && !edit.all)) return undefined;
    content = edit.all ? content.split(edit.old).join(edit.new) : content.replace(edit.old, () => edit.new);
  }
  return content;
}

/** The 1-based line where `needle` first starts in `text`. */
export function lineOf(text: string, needle: string): number | undefined {
  const at = text.indexOf(needle);
  return at < 0 ? undefined : text.slice(0, at).split("\n").length;
}
