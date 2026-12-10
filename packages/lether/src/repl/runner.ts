/**
 * Running one execute_js program: a fresh glove-js session per call, the
 * registered groups as frozen namespace objects, the rules checked inside
 * every function, and a bounded result.
 *
 * glove-js binds a registered function to a single argument object. The
 * groups here take positional arguments (`fs.read(path, { limit })`), so each
 * function is registered under an internal name and a short prelude, run in
 * the same session before the program, builds the namespaces from arrow
 * functions that forward their arguments.
 */
import { JsSession, parseProgram, type ToolFn } from "glove-js";
import type { ToolOutput } from "../gateway.js";
import type { CallDescriptor } from "../permissions.js";
import type { Session } from "../session.js";
import type { LetherThread } from "../threads.js";
import { ReplRefusal, type ReplCallContext, type ReplGroup } from "./registry.js";

export interface ReplLimits {
  /** Wall time for one program. */
  timeoutMs: number;
  /** Interpreter steps for one program; an endless loop ends here. */
  fuel: number;
  /** Function calls one program may make. */
  maxCalls: number;
  /** Bytes all functions together may bring in for one program. */
  maxReadBytes: number;
  /** Characters of the serialised value returned to the model. */
  maxValueChars: number;
  /** Characters of console output returned to the model. */
  maxPrintChars: number;
}

export const DEFAULT_LIMITS: ReplLimits = {
  timeoutMs: 30_000,
  fuel: 1_000_000,
  maxCalls: 400,
  maxReadBytes: 16_000_000,
  maxValueChars: 8_000,
  maxPrintChars: 4_000,
};

/** What `elide` keeps of the value before it is serialised and bounded as a whole. */
const ELIDE = { maxItems: 200, maxString: 4_000, maxDepth: 8 };

/** A limit was reached. The program could catch it, so the runner also remembers it and fails the call. */
class StopError extends Error {}

function serialise(value: unknown): string {
  if (value === undefined) return "undefined";
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function cut(text: string, max: number): { text: string; cut: boolean } {
  return text.length <= max ? { text, cut: false } : { text: text.slice(0, max), cut: true };
}

/** A program that ends with a top-level `return` runs as the body of an async function. */
function prepare(code: string): string {
  try {
    parseProgram(code);
    return code;
  } catch (cause) {
    if (cause instanceof Error && /'return' outside of function/.test(cause.message)) return `(async () => {\n${code}\n})()`;
    return code;
  }
}

export interface RunProgramOptions {
  session: Session;
  thread: LetherThread;
  groups: ReadonlyArray<ReplGroup>;
  limits?: Partial<ReplLimits>;
  signal?: AbortSignal;
}

export async function runReplProgram(code: string, options: RunProgramOptions): Promise<ToolOutput> {
  const { session, thread, groups } = options;
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  const workbench = session.workbenchFor(thread);
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onAbort, { once: true });

  const refusals: string[] = [];
  const notes: string[] = [];
  const counts = new Map<string, number>();
  let calls = 0;
  let bytes = 0;
  let stopped: string | undefined;
  const stop = (reason: string): never => {
    stopped ??= reason;
    throw new StopError(reason);
  };

  const refuse = (fn: string, subject: string, reason: string): never => {
    const line = `${fn}(${subject}): ${reason}`;
    if (!refusals.includes(line)) refusals.push(line);
    throw new ReplRefusal(`Not allowed: ${line}`);
  };
  const verdictFor = (call: CallDescriptor) => session.policyFor(thread).decide(call);
  const ctx: ReplCallContext = {
    session, thread, workbench, signal: controller.signal,
    checkRead(path, fn) {
      let relative: string;
      let decided: string[];
      try {
        relative = workbench.relative(path);
        // A link is decided by its name and by what it names, as the read tool decides it.
        decided = workbench.decisionPaths(path);
      } catch (cause) {
        return refuse(fn, path, cause instanceof Error ? cause.message : String(cause));
      }
      const verdict = verdictFor({ tool: "read", kind: "read", paths: decided });
      if (verdict.decision === "deny") refuse(fn, relative, verdict.reason);
      if (verdict.decision === "ask") refuse(fn, relative, `${verdict.reason} A program cannot ask for approval; use the read tool for this file.`);
      return relative;
    },
    mayRead(path) {
      let decided: string[];
      try {
        decided = workbench.decisionPaths(path, ".");
      } catch {
        return false;
      }
      return verdictFor({ tool: "read", kind: "read", paths: decided }).decision === "allow";
    },
    check(call, fn) {
      const verdict = verdictFor(call);
      const subject = call.paths?.join(", ") ?? call.command ?? "";
      if (verdict.decision === "deny") refuse(fn, subject, verdict.reason);
      if (verdict.decision === "ask") refuse(fn, subject, `${verdict.reason} A program cannot ask for approval; call the tool directly.`);
    },
    charge(n) {
      bytes += n;
      if (bytes > limits.maxReadBytes) stop(`The program read more than ${limits.maxReadBytes} bytes, its limit. Search first and read less.`);
    },
    note(text) {
      if (!notes.includes(text)) notes.push(text);
    },
  };

  const js = JsSession.create({ fuel: limits.fuel, elide: ELIDE });
  const prelude: string[] = [];
  groups.forEach((group, g) => {
    const members: string[] = [];
    Object.entries(group.functions).forEach(([name, fn], f) => {
      const internal = `lether_g${g}__f${f}`;
      const label = `${group.name}.${name}`;
      const tool: ToolFn = {
        name: internal,
        async call(input) {
          if (controller.signal.aborted) throw new StopError("The program was stopped.");
          if (++calls > limits.maxCalls) stop(`The program made more than ${limits.maxCalls} function calls, its limit. Do the work in fewer calls: grep once, then read what matched.`);
          counts.set(label, (counts.get(label) ?? 0) + 1);
          return fn.run(ctx, ...((input as { args?: unknown[] }).args ?? []));
        },
      };
      js.register(tool);
      members.push(`${JSON.stringify(name)}: (...a) => ${internal}({ args: a })`);
    });
    prelude.push(`const ${group.name} = Object.freeze({ ${members.join(", ")} });`);
  });
  const signatures = groups.map((group) => [
    `${group.name}: ${group.description}`,
    ...Object.entries(group.functions).map(([, fn]) => `  ${group.name}.${fn.signature}${fn.description ? `: ${fn.description}` : ""}`),
  ].join("\n"));
  js.register({
    name: "lether_help",
    async call(input) {
      const wanted = (input as { args?: unknown[] }).args?.[0];
      const group = groups.findIndex((entry) => entry.name === wanted);
      return group >= 0 ? signatures[group] : signatures.join("\n");
    },
  });
  // Calls already resolve where they are made, so Promise.all only has to hand back what it is given.
  prelude.push("const Promise = Object.freeze({ all: (xs) => xs, allSettled: (xs) => xs.map((value) => ({ status: \"fulfilled\", value })), resolve: (x) => x });");
  prelude.push("const help = (...a) => lether_help({ args: a });");
  await js.execute(prelude.join("\n"));

  const started = Date.now();
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => { controller.abort(); resolve("timeout"); }, limits.timeoutMs);
  });
  let outcome: { ok: true; value: unknown; elided: boolean; stdout: string[] } | { ok: false; error: string; stdout: string[] };
  try {
    const raced = await Promise.race([js.execute(prepare(code), { signal: controller.signal }), timedOut]);
    if (raced === "timeout") {
      outcome = { ok: false, error: `The program was stopped after ${limits.timeoutMs} ms, its time limit. Do less in one program: narrow the search, read fewer files.`, stdout: [] };
    } else if (stopped) {
      outcome = { ok: false, error: stopped, stdout: raced.stdout ?? [] };
    } else {
      outcome = { ok: true, value: raced.value, elided: raced.elided, stdout: raced.stdout ?? [] };
    }
  } catch (cause) {
    // glove-js adds a note that effects already fired; nothing here has effects.
    let message = (cause instanceof Error ? cause.message : String(cause)).split("\nNOTE:")[0]!;
    if (/computation budget exceeded/.test(message)) {
      message = `The program was stopped after ${limits.fuel} steps, its whole budget, as an endless or very long loop would be. Narrow the work: filter before mapping, return counts rather than building large values.`;
    } else if (message === "aborted" && controller.signal.aborted) {
      message = options.signal?.aborted ? "The program was cancelled." : `The program was stopped after ${limits.timeoutMs} ms, its time limit.`;
    } else if (stopped) {
      message = stopped;
    } else {
      message = `The program failed: ${message}`;
    }
    outcome = { ok: false, error: message, stdout: [] };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
    controller.abort();
  }

  const parts: string[] = [];
  if (outcome.ok) {
    const value = cut(serialise(outcome.value), limits.maxValueChars);
    parts.push(value.text);
    if (value.cut) parts.push(`(The value was cut at ${limits.maxValueChars} characters. Return less: counts, paths and line numbers, or a slice.)`);
    else if (outcome.elided) parts.push("(Long arrays or strings in the value were shortened. Return less, or a slice.)");
  } else {
    parts.push(outcome.error);
  }
  if (outcome.stdout.length) {
    const printed = cut(outcome.stdout.join("\n"), limits.maxPrintChars);
    parts.push(`printed:\n${printed.text}${printed.cut ? `\n(console output cut at ${limits.maxPrintChars} characters)` : ""}`);
  }
  if (refusals.length) parts.push(`refused inside the program:\n${refusals.map((line) => `- ${line}`).join("\n")}`);
  if (notes.length) parts.push(notes.join("\n"));
  const summary = [...counts].map(([name, n]) => `${name}×${n}`).join(", ");
  parts.push(`(${summary ? `calls: ${summary}; ` : ""}${Date.now() - started} ms)`);
  return { ok: outcome.ok, text: parts.join("\n\n") };
}
