/**
 * The hook bus: lifecycle events a project can observe or veto.
 *
 * Event names and the command contract follow Claude Code's hooks where they
 * overlap, so existing hook configuration can be pointed at this bus: a
 * command receives the event as JSON on stdin, exit 0 passes, exit 2 blocks
 * with stderr as the reason, and JSON on stdout can carry a decision.
 */
import { spawn } from "node:child_process";
import { canonicalTool, type Decision } from "./permissions.js";

export type HookEvent =
  | "SessionStart" | "SessionEnd" | "UserPromptSubmit"
  | "PreToolUse" | "PermissionRequest" | "PostToolUse" | "PostToolUseFailure"
  | "SubagentStart" | "SubagentStop" | "TaskCreated" | "TaskCompleted"
  | "ThreadMessage" | "Stop" | "FileChanged" | "CwdChanged" | "Notification"
  /** Before a thread's conversation is compacted. Context a handler returns is added to the compaction instructions. */
  | "PreCompact"
  /** After compaction, with the summary. Observe only. */
  | "PostCompact";

/**
 * What a `Notification` is about: `approval` (a call waits for a person),
 * `question` (the `ask` tool waits for an answer), `turn-finished`, and
 * `worktrees-kept` (dispose left worktrees with unintegrated work on disk;
 * the payload's `worktrees` lists them).
 */
export type NotificationKind = "approval" | "question" | "turn-finished" | "worktrees-kept" | "model-retry";

export interface HookPayload {
  event: HookEvent;
  /** The thread the event happened on. */
  thread?: string;
  tool?: string;
  input?: unknown;
  result?: unknown;
  [key: string]: unknown;
}

export interface HookResult {
  /**
   * `deny` and `block` stop the action; `ask` forces a prompt; `allow` (and
   * Claude Code's legacy `approve`) skips one. Any other value counts as the
   * handler having failed: it is listed in `failures` and nothing it returned applies.
   */
  decision?: Decision | "block" | "approve";
  reason?: string;
  /** Replaces the tool input (PreToolUse). */
  input?: unknown;
  /** Text added for the model. */
  context?: string;
  /**
   * End the thread's turn after this event, with this reason (Claude Code's
   * `continue: false` and `stopReason`). Unlike `deny`, which refuses one
   * action and lets the turn go on, this ends the turn.
   */
  stop?: string;
}

export type HookHandler = (payload: HookPayload, signal?: AbortSignal) => HookResult | void | Promise<HookResult | void>;

export interface HookOutcome {
  decision?: Decision;
  reason?: string;
  input?: unknown;
  context: string[];
  /** Handlers that threw or timed out. They never block on their own. */
  failures: string[];
  /** Set when a handler asked to end the turn: the first such reason. */
  stop?: string;
}

interface Registration {
  event: HookEvent;
  matcher?: RegExp;
  handler: HookHandler;
  name: string;
}

function toMatcher(matcher: string | RegExp | undefined): RegExp | undefined {
  if (matcher === undefined || matcher === "" || matcher === "*") return undefined;
  if (matcher instanceof RegExp) return matcher;
  // Claude Code matchers name its tools ("Bash", "Edit|Write"); match Lether's names too.
  const alternatives = matcher.split("|").map((part) => part.trim()).filter(Boolean);
  const names = new Set<string>();
  // A whole-server name (`mcp__github`) becomes `github__*`, every tool of the server.
  for (const part of alternatives) { names.add(part); names.add(canonicalTool(part).replace(/__\*$/, "__.*")); }
  return new RegExp(`^(?:${[...names].join("|")})$`);
}

const RANK: Record<Decision, number> = { allow: 0, ask: 1, deny: 2 };

/**
 * A handler's decision as one of Lether's three. Claude Code's legacy values
 * are read as theirs (`approve` is allow, `block` is deny). Anything else is
 * not a decision: undefined means none was given, null that it is unknown.
 */
function normaliseDecision(value: unknown): Decision | undefined | null {
  if (value === undefined || value === null || value === "") return undefined;
  switch (value) {
    case "allow": case "approve": return "allow";
    case "ask": return "ask";
    case "deny": case "block": return "deny";
    default: return null;
  }
}

/** Most characters kept of each of a command hook's stdout and stderr; the rest is dropped and the output marked truncated. */
export const HOOK_OUTPUT_MAX_CHARS = 1_000_000;

/** Command hooks' process groups still running, so an exiting host leaves none behind. */
const liveGroups = new Set<number>();
let exitHookInstalled = false;

function killGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // Already gone.
  }
}

function installExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once("exit", () => {
    for (const pid of liveGroups) killGroup(pid, "SIGKILL");
  });
}

export class HookBus {
  private registrations: Registration[] = [];

  /** Register a handler. `matcher` filters by tool name, as a regex or `A|B` list. */
  on(event: HookEvent, handler: HookHandler, options: { matcher?: string | RegExp; name?: string } = {}): () => void {
    const matcher = toMatcher(options.matcher);
    const registration: Registration = { event, handler, name: options.name ?? `${event}#${this.registrations.length + 1}`, ...(matcher ? { matcher } : {}) };
    this.registrations.push(registration);
    return () => { this.registrations = this.registrations.filter((entry) => entry !== registration); };
  }

  /** Register a command hook that follows the stdin/exit-code contract. */
  onCommand(event: HookEvent, command: string, options: { matcher?: string | RegExp; cwd?: string; timeoutMs?: number; name?: string; env?: Record<string, string> } = {}): () => void {
    return this.on(event, (payload, signal) => runCommandHook(command, payload, {
      cwd: options.cwd, timeoutMs: options.timeoutMs ?? 30_000, signal, ...(options.env ? { env: options.env } : {}),
    }), {
      ...(options.matcher !== undefined ? { matcher: options.matcher } : {}),
      name: options.name ?? command,
    });
  }

  has(event: HookEvent): boolean {
    return this.registrations.some((registration) => registration.event === event);
  }

  /** Run every handler for an event. The most restrictive decision wins. */
  async emit(event: HookEvent, payload: Omit<HookPayload, "event">, signal?: AbortSignal): Promise<HookOutcome> {
    const outcome: HookOutcome = { context: [], failures: [] };
    const full = { ...payload, event } as HookPayload;
    for (const registration of this.registrations) {
      if (registration.event !== event) continue;
      if (registration.matcher && !(typeof full.tool === "string" && registration.matcher.test(full.tool))) continue;
      let result: HookResult | void;
      try {
        result = await registration.handler(outcome.input !== undefined ? { ...full, input: outcome.input } : full, signal);
      } catch (cause) {
        outcome.failures.push(`${registration.name}: ${cause instanceof Error ? cause.message : String(cause)}`);
        continue;
      }
      if (!result) continue;
      // An unknown decision is a broken hook: it counts as failed, and nothing it returned applies.
      const decision = normaliseDecision(result.decision);
      if (decision === null) {
        outcome.failures.push(`${registration.name}: returned an unknown decision ${JSON.stringify(result.decision)}`);
        continue;
      }
      if (result.context) outcome.context.push(result.context);
      if (result.stop !== undefined && outcome.stop === undefined) outcome.stop = result.stop;
      if (result.input !== undefined) outcome.input = result.input;
      if (decision) {
        if (outcome.decision === undefined || RANK[decision] > RANK[outcome.decision]) {
          outcome.decision = decision;
          outcome.reason = result.reason ?? `${registration.name} returned ${decision}`;
        }
      }
    }
    return outcome;
  }
}

/**
 * The environment of a hook process: the host's, then `extra`. Never
 * NODE_TEST_CONTEXT: inherited from a parent `node --test`, it makes a
 * nested `node --test` in the hook exit 0 whatever its tests did.
 */
function hookEnv(extra: Record<string, string> | undefined): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

/** Run one command hook and translate its exit code and output. `env` is merged over the host's environment. */
export function runCommandHook(
  command: string,
  payload: HookPayload,
  options: { cwd?: string; timeoutMs: number; signal?: AbortSignal; env?: Record<string, string> },
): Promise<HookResult | void> {
  return new Promise((resolve, reject) => {
    // Its own process group, so a timeout or an abort kills what the command started, not only bash.
    const child = spawn("bash", ["-c", command], { cwd: options.cwd, env: hookEnv(options.env), stdio: ["pipe", "pipe", "pipe"], detached: true });
    const pid = child.pid;
    if (pid !== undefined) { installExitHook(); liveGroups.add(pid); }
    const kill = () => { if (pid !== undefined) killGroup(pid, "SIGKILL"); else child.kill("SIGKILL"); };
    let stdout = "";
    let stderr = "";
    let truncated = false;
    const collect = (kept: string, chunk: Buffer | string): string => {
      if (kept.length >= HOOK_OUTPUT_MAX_CHARS) { truncated = true; return kept; }
      const next = kept + String(chunk);
      if (next.length > HOOK_OUTPUT_MAX_CHARS) { truncated = true; return next.slice(0, HOOK_OUTPUT_MAX_CHARS); }
      return next;
    };
    const timer = setTimeout(() => { kill(); reject(new Error(`timed out after ${options.timeoutMs} ms`)); }, options.timeoutMs);
    const onAbort = () => kill();
    options.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk) => { stdout = collect(stdout, chunk); });
    child.stderr.on("data", (chunk) => { stderr = collect(stderr, chunk); });
    child.on("error", (cause) => { clearTimeout(timer); if (pid !== undefined) liveGroups.delete(pid); reject(cause); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (pid !== undefined) liveGroups.delete(pid);
      options.signal?.removeEventListener("abort", onAbort);
      const note = `\n(output truncated: the hook printed more than ${HOOK_OUTPUT_MAX_CHARS} characters)`;
      if (code === 2) return resolve({ decision: "deny", reason: `${stderr.trim()}${truncated && stderr.length >= HOOK_OUTPUT_MAX_CHARS ? note : ""}` || `${command} exited 2` });
      if (code !== 0) return reject(new Error(`exited ${code}: ${stderr.trim().slice(0, 200)}`));
      const text = stdout.trim();
      // Cut JSON cannot be read as a decision: the output is context, marked as cut.
      if (truncated && stdout.length >= HOOK_OUTPUT_MAX_CHARS) return resolve({ context: `${text}${note}` });
      if (!text.startsWith("{")) return resolve(text ? { context: text } : undefined);
      try {
        const parsed = JSON.parse(text) as Record<string, unknown> & { hookSpecificOutput?: Record<string, unknown> };
        const specific = parsed.hookSpecificOutput ?? {};
        // PermissionRequest answers with `decision: { behavior, message, updatedInput }`.
        const request = specific.decision && typeof specific.decision === "object" ? specific.decision as Record<string, unknown> : undefined;
        const decision = (specific.permissionDecision ?? request?.behavior ?? parsed.decision) as HookResult["decision"] | undefined;
        const reason = (specific.permissionDecisionReason ?? request?.message ?? parsed.reason) as string | undefined;
        const context = (specific.additionalContext ?? parsed.context) as string | undefined;
        const input = specific.updatedInput ?? request?.updatedInput ?? parsed.input;
        // Claude Code: `continue: false` ends the turn after the hook, with `stopReason` shown.
        const stop = parsed.continue === false ? (typeof parsed.stopReason === "string" && parsed.stopReason.trim() ? parsed.stopReason.trim() : `${command} asked to stop`) : undefined;
        resolve({
          ...(decision ? { decision } : {}), ...(reason ? { reason } : {}), ...(context ? { context } : {}), ...(input !== undefined ? { input } : {}),
          ...(stop !== undefined ? { stop } : {}),
        });
      } catch {
        resolve({ context: text });
      }
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(JSON.stringify(payload));
  });
}
