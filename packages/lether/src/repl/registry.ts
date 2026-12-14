/**
 * The functions an `execute_js` program can call, grouped under a name
 * (`fs`, `git`, `code`, an MCP server).
 *
 * Every function here must be read-only: nothing registered may write,
 * delete, or run a command of the model's choosing. That is what keeps every
 * write behind the permission gate, one call at a time.
 */
import { fnSignature, missingRequired, unknownKeys, type ToolFn } from "glove-scratchpad/fns";
import type { CallDescriptor } from "../permissions.js";
import type { Session } from "../session.js";
import type { LetherThread } from "../threads.js";
import type { HostWorkbench } from "../workbench.js";

/** A call a function made that the thread's rules do not allow outright. */
export class ReplRefusal extends Error {
  override readonly name = "ReplRefusal";
}

/** What a function sees of the program it runs in. One per `execute_js` call. */
export interface ReplCallContext {
  readonly session: Session;
  readonly thread: LetherThread;
  /** The thread's workbench: paths are confined to its root. */
  readonly workbench: HostWorkbench;
  /** Aborted when the program runs out of time or the call is cancelled. */
  readonly signal: AbortSignal;
  /**
   * Confine a path to the root and check that the thread may read it, exactly
   * as the `read` tool would be checked. Returns the path relative to the root.
   * Throws a `ReplRefusal` (recorded for the result) when it may not.
   */
  checkRead(path: string, fn: string): string;
  /** Whether a root-relative path may be read, for leaving entries out of a result. Records nothing. */
  mayRead(path: string): boolean;
  /** Check any call against the thread's rules. Throws a `ReplRefusal` unless it is allowed outright. */
  check(call: CallDescriptor, fn: string): void;
  /** Count bytes a function brought in against the program's read budget. Throws when it is spent. */
  charge(bytes: number): void;
  /** A line for the result, outside the program's value: something left out, say. */
  note(text: string): void;
}

/** A direct tool call a function stands for, as PreToolUse and PostToolUse hooks see it. */
export interface ReplHookCall {
  tool: string;
  input: Record<string, unknown>;
}

export interface ReplFunction {
  /** As the model should call it, without the group: `read(path, { offset?, limit? }) → string`. */
  signature: string;
  /** One line, shown after the signature. */
  description?: string;
  /**
   * The direct tool calls this call stands for, from the program's own
   * arguments: the runner emits PreToolUse for each before `run` (a deny or
   * ask refuses the call) and PostToolUse after it. Absent: one call named
   * `group.function` with `{ args }`. May return [] when nothing is touched;
   * a throw counts as [] (`run` then rejects the arguments).
   */
  hookCalls?(...args: unknown[]): ReplHookCall[];
  /** Arguments are the program's own, in order. Throw an Error to fail the call with a message. */
  run(ctx: ReplCallContext, ...args: unknown[]): unknown | Promise<unknown>;
}

export interface ReplGroup {
  name: string;
  description: string;
  functions: Readonly<Record<string, ReplFunction>>;
}

export interface RegisterOptions {
  /** One line on what the group is for, shown in the tool description. */
  description: string;
}

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Names a program already has, or that the interpreter refuses. */
const RESERVED = new Set([
  "Math", "JSON", "Object", "Array", "Number", "String", "Boolean", "console", "parseInt", "parseFloat",
  "isNaN", "isFinite", "Infinity", "NaN", "undefined", "Set", "Map", "Date", "RegExp", "Error", "Promise",
  "help", "eval", "Function", "globalThis", "window", "global", "process", "require", "arguments",
  "search", "servers", "fns", "describe", "search_functions", "list_servers", "list_functions", "describe_function",
]);

const FORBIDDEN_MEMBERS = new Set([
  "constructor", "__proto__", "prototype", "__defineGetter__", "__defineSetter__", "__lookupGetter__",
  "__lookupSetter__", "call", "apply", "bind", "caller", "arguments",
]);

function fromToolFn(group: string, fn: ToolFn): [string, ReplFunction] {
  if (fn.readOnlyHint !== true) {
    throw new Error(`${fn.name} is not marked read-only (readOnlyHint: true), so it cannot be called from execute_js. Mount it as a direct tool so each call passes the permission gate.`);
  }
  const member = fn.name.startsWith(`${group}__`) ? fn.name.slice(group.length + 2) : fn.name;
  const signature = fnSignature(fn);
  return [member, {
    signature: `${member}${signature.slice(fn.name.length)}`,
    // Hooks see the tool under its own name, as a direct call of it would be seen.
    hookCalls: (arg) => [{ tool: fn.name, input: arg && typeof arg === "object" && !Array.isArray(arg) ? arg as Record<string, unknown> : {} }],
    async run(ctx, arg) {
      const label = `${group}.${member}`;
      if (arg !== undefined && (typeof arg !== "object" || arg === null || Array.isArray(arg))) {
        throw new Error(`${label} takes one argument object, such as ${label}({ … }).`);
      }
      const args = (arg ?? {}) as Record<string, unknown>;
      const missing = missingRequired(fn, args);
      if (missing.length) throw new Error(`${label} needs ${missing.map((key) => `'${key}'`).join(", ")}.`);
      const unknown = unknownKeys(fn, args);
      if (unknown.length) throw new Error(`${label} has no parameter '${unknown[0]!.key}'${unknown[0]!.hint ? `; did you mean '${unknown[0]!.hint}'?` : "."}`);
      // Rules written against the tool's own name (a deny or ask on it) hold here too.
      ctx.check({ tool: fn.name, kind: "read" }, label);
      return fn.call(args, { signal: ctx.signal });
    },
  }];
}

export class ReplRegistry {
  private readonly entries = new Map<string, ReplGroup>();

  /**
   * Add a group of read-only functions. `fns` is either functions written
   * for the REPL, or `ToolFn`s (from `fnsFromMcp`, say), which must each be
   * marked `readOnlyHint: true`; a `group__` prefix on their names is dropped.
   */
  register(group: string, fns: Readonly<Record<string, ReplFunction>> | ReadonlyArray<ToolFn>, options: RegisterOptions): void {
    if (!IDENTIFIER.test(group) || RESERVED.has(group) || group.startsWith("lether_") || group.includes("__")) {
      throw new Error(`${group} cannot name a group of execute_js functions: use a plain identifier that is not a JavaScript global.`);
    }
    if (this.entries.has(group)) throw new Error(`execute_js already has a group named ${group}.`);
    const functions: Record<string, ReplFunction> = {};
    const pairs = Array.isArray(fns)
      ? (fns as ReadonlyArray<ToolFn>).map((fn) => fromToolFn(group, fn))
      : Object.entries(fns as Readonly<Record<string, ReplFunction>>);
    for (const [name, fn] of pairs) {
      if (!IDENTIFIER.test(name) || FORBIDDEN_MEMBERS.has(name)) throw new Error(`${group}.${name} is not a name a program can call.`);
      if (Object.hasOwn(functions, name)) throw new Error(`${group}.${name} is registered twice.`);
      functions[name] = fn;
    }
    if (!Object.keys(functions).length) throw new Error(`The group ${group} has no functions.`);
    this.entries.set(group, { name: group, description: options.description, functions: Object.freeze(functions) });
  }

  groups(): ReplGroup[] {
    return [...this.entries.values()];
  }

  has(group: string): boolean {
    return this.entries.has(group);
  }
}
