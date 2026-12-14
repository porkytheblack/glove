/**
 * The daemon's sessions: each one an `openSurface` on a project root, with at
 * most one turn running and a short queue behind it.
 *
 * Roots are checked against the allowlist after resolving symlinks, so a
 * link inside an allowed root cannot lead the agent out of it. A session
 * nobody uses (no turn, no open question, no event stream) for `idleMs` is
 * closed; so is every session when the daemon stops.
 */
import { randomBytes } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { openSurface, type ModelChoice, type PendingInteraction, type RunResult, type Surface, type SurfaceOptions } from "lether";

export type TrustChoice = "stored" | "trusted" | "untrusted";
export type ModeChoice = "plan" | "default" | "accept-edits" | "auto";

export interface CreateSessionInput {
  root: string;
  /** A model name the daemon's `resolveModel` knows; absent: the daemon's default. */
  model?: string;
  mode?: ModeChoice;
  /** "stored" (default) uses the trust decision saved for the project and never asks. */
  trust?: TrustChoice;
  /** A saved Lether session id to continue (needs `persist`). */
  resume?: string;
  /** A free-form name a client can find the session by, such as "foundry:<conversation>". */
  label?: string;
  /** The most model calls one turn may make (Lether's default otherwise). */
  maxTurns?: number;
}

export interface TurnOutcome {
  turn: number;
  status: "completed" | "failed" | "interrupted";
  text: string;
  complete: boolean;
  rounds: number;
  problems: string[];
  questions?: string[];
  stopped?: string;
  /** Set when the turn ended because the model's reply was cut off at its output limit: why it counts as cut off. */
  cutOff?: string;
  /** Why the turn failed, when it did. */
  error?: string;
  startedAt: string;
  finishedAt: string;
}

export interface SessionInfo {
  id: string;
  label?: string;
  root: string;
  model: string;
  mode: ModeChoice;
  maxTurns?: number;
  trust: string;
  /** The saved Lether session id, when the session is persisted. */
  letherSessionId?: string;
  rootThread: string;
  status: "idle" | "running" | "closed";
  /** Turns started so far. */
  turns: number;
  running?: { turn: number; startedAt: string };
  queued: number;
  pending: number;
  lastSeq: number;
  createdAt: string;
  lastActiveAt: string;
  lastResult?: TurnOutcome;
  /** What was not loaded and why (bounded). */
  problems: string[];
}

export class SessionError extends Error {
  override readonly name = "SessionError";
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export interface SessionManagerOptions {
  /** The user's home: Lether's settings, trust and saved sessions live under it. */
  home: string;
  /** Project roots sessions may be opened in (or under). Empty: none. */
  roots: ReadonlyArray<string>;
  /** The model for a name, or the default model for `undefined`; undefined when the name is unknown. */
  resolveModel: (name: string | undefined) => ModelChoice | undefined;
  maxSessions?: number;
  /** Close a session nobody has used for this long. Default 30 minutes; 0 or less turns it off. */
  idleMs?: number;
  /** Prompts that may wait behind a running turn. Default 8. */
  maxQueue?: number;
  /** How long an approval or question waits for an answer. Default: no limit. */
  interactionTimeoutMs?: number;
  /**
   * How long an approval or question may wait while no client is attached
   * (no event stream open and no poll of its pending requests): then it is
   * cancelled, and the model is told nobody was there. Default 60 s; 0 or
   * less waits for as long as `interactionTimeoutMs` allows.
   */
  unattendedMs?: number;
  /** Save sessions to disk (resumable). Default true. */
  persist?: boolean;
  /** Passed to `openSurface`. */
  watch?: boolean;
  semantic?: boolean;
  /** Persist allow-always answers to the project's local settings. Default true. */
  persistAlwaysAllow?: boolean;
  /** Extra `openSurface` options, for embedders (extensions, environment). */
  surface?: Partial<Omit<SurfaceOptions, "root" | "home" | "model" | "resolveModel" | "trust" | "session" | "interactions">>;
}

interface Queued {
  turn: number;
  prompt: string;
  resolve: (outcome: TurnOutcome) => void;
}

const MAX_PROBLEMS = 50;
const KEPT_OUTCOMES = 32;

function realDirectory(path: string): string | undefined {
  try {
    const real = realpathSync(resolve(path));
    return statSync(real).isDirectory() ? real : undefined;
  } catch {
    return undefined;
  }
}

function inside(parent: string, child: string): boolean {
  if (parent === child) return true;
  const rel = relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel) && !rel.split(sep).includes("..");
}

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

class ManagedSession {
  readonly createdAt = new Date().toISOString();
  lastActive = Date.now();
  streams = 0;
  turns = 0;
  running: { turn: number; startedAt: string; controller: AbortController; done: Promise<TurnOutcome> } | undefined;
  readonly queue: Queued[] = [];
  readonly outcomes = new Map<number, Promise<TurnOutcome>>();
  lastResult: TurnOutcome | undefined;
  closing: Promise<void> | undefined;
  /** When a client last asked for the pending requests. */
  lastPolled = 0;
  /** When the last event stream closed. */
  lastDetached = 0;
  /** Armed while requests wait and no client may be attached. */
  unattended: NodeJS.Timeout | undefined;

  constructor(
    readonly id: string,
    readonly surface: Surface,
    readonly input: { root: string; model: string; mode: ModeChoice; label?: string; maxTurns?: number },
  ) {}

  touch(): void {
    this.lastActive = Date.now();
  }

  info(): SessionInfo {
    const { assembled } = this.surface;
    return {
      id: this.id,
      ...(this.input.label ? { label: this.input.label } : {}),
      root: this.input.root,
      model: this.input.model,
      mode: this.input.mode,
      ...(this.input.maxTurns !== undefined ? { maxTurns: this.input.maxTurns } : {}),
      trust: assembled.trust.state,
      ...(assembled.sessionId ? { letherSessionId: assembled.sessionId } : {}),
      rootThread: this.surface.lether.root.id,
      status: this.closing ? "closed" : this.running ? "running" : "idle",
      turns: this.turns,
      ...(this.running ? { running: { turn: this.running.turn, startedAt: this.running.startedAt } } : {}),
      queued: this.queue.length,
      pending: this.surface.interactions.pending().length,
      lastSeq: this.surface.events.lastSeq,
      createdAt: this.createdAt,
      lastActiveAt: new Date(this.lastActive).toISOString(),
      ...(this.lastResult ? { lastResult: this.lastResult } : {}),
      problems: assembled.problems.slice(0, MAX_PROBLEMS).map((problem) => clip(problem, 500)),
    };
  }
}

/**
 * Whether a session's lead takes images. On the default model: `surface.vision` (undefined lets the
 * settings decide). On a named model: whether `surface.visionModels` names it, so a session opened on
 * an alias nobody declared is never sent an image.
 */
function visionFor(surface: SessionManagerOptions["surface"], model: string | undefined): { vision?: boolean } {
  if (model !== undefined && model !== "default") return { vision: surface?.visionModels?.includes(model) ?? false };
  return surface?.vision !== undefined ? { vision: surface.vision } : {};
}

export class SessionManager {
  private readonly sessions = new Map<string, ManagedSession>();
  private readonly roots: string[];
  private opening = 0;
  private timer: NodeJS.Timeout | undefined;
  private closed = false;

  constructor(private readonly options: SessionManagerOptions) {
    // Resolve the allowlist once: a root that does not exist is dropped, not trusted later.
    this.roots = options.roots.map((root) => realDirectory(root)).filter((root): root is string => Boolean(root));
    const idle = options.idleMs ?? 30 * 60_000;
    if (idle > 0) {
      this.timer = setInterval(() => void this.sweep(idle), Math.max(50, Math.min(idle / 4, 30_000)));
      this.timer.unref();
    }
  }

  allowedRoots(): string[] {
    return [...this.roots];
  }

  /** The real directory for `root`, or a SessionError when it is not allowed. */
  checkRoot(root: string): string {
    if (!isAbsolute(root)) throw new SessionError(400, "root must be an absolute path.");
    const real = realDirectory(root);
    if (!real) throw new SessionError(400, "root is not an existing directory.");
    if (!this.roots.some((allowed) => inside(allowed, real))) {
      throw new SessionError(403, "root is outside the project roots this daemon was started with. Start letherd with --root <dir> to allow it.");
    }
    return real;
  }

  async create(input: CreateSessionInput): Promise<SessionInfo> {
    if (this.closed) throw new SessionError(503, "The daemon is shutting down.");
    const root = this.checkRoot(input.root);
    const max = this.options.maxSessions ?? 16;
    if (this.sessions.size + this.opening >= max) throw new SessionError(429, `The daemon already has ${max} sessions open; close one first.`);
    const model = this.options.resolveModel(input.model);
    if (!model) throw new SessionError(400, `Unknown model ${JSON.stringify(input.model)}; use a name this daemon was configured with.`);
    if (input.resume && this.options.persist === false) throw new SessionError(400, "This daemon does not save sessions, so none can be resumed.");
    const mode = input.mode ?? "default";
    let surface: Surface | undefined;
    // Allow-always answers go to the project's local settings once the session exists.
    let alwaysAllow: ((rule: string) => unknown) | undefined;
    this.opening++;
    try {
      surface = await openSurface({
        ...this.options.surface,
        root,
        home: this.options.home,
        model,
        resolveModel: (name) => this.options.resolveModel(name),
        flags: { ...this.options.surface?.flags, mode },
        trust: input.trust === "trusted" ? "trusted" : input.trust === "untrusted" ? "untrusted" : "prompt",
        session: input.resume ?? "new",
        persist: this.options.persist !== false,
        ...(this.options.watch !== undefined ? { watch: this.options.watch } : {}),
        ...(this.options.semantic !== undefined ? { semantic: this.options.semantic } : {}),
        ...(input.maxTurns !== undefined ? { maxTurns: input.maxTurns } : {}),
        ...visionFor(this.options.surface, input.model),
        interactions: {
          ...(this.options.interactionTimeoutMs !== undefined ? { timeoutMs: this.options.interactionTimeoutMs } : {}),
          ...(this.options.persistAlwaysAllow === false ? {} : { alwaysAllow: (rules: string[]) => { for (const rule of rules) alwaysAllow?.(rule); } }),
        },
      });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (cause instanceof Error && cause.name === "SessionLockedError") throw new SessionError(409, clip(message, 500));
      throw new SessionError(500, `The session could not be opened: ${clip(message, 500)}`);
    } finally {
      this.opening--;
    }
    const opened = surface;
    alwaysAllow = (rule) => opened.assembled.alwaysAllow(rule);
    if (this.closed) {
      await opened.close("The daemon is shutting down.");
      throw new SessionError(503, "The daemon is shutting down.");
    }
    const id = `s_${randomBytes(12).toString("hex")}`;
    const session = new ManagedSession(id, opened, {
      root, model: input.model ?? "default", mode,
      ...(input.label ? { label: input.label } : {}), ...(input.maxTurns !== undefined ? { maxTurns: input.maxTurns } : {}),
    });
    this.sessions.set(id, session);
    opened.interactions.onRequest(() => this.watchUnattended(session));
    return session.info();
  }

  list(filter: { label?: string } = {}): SessionInfo[] {
    return [...this.sessions.values()].filter((session) => filter.label === undefined || session.input.label === filter.label).map((session) => session.info());
  }

  private live(id: string): ManagedSession {
    const session = this.sessions.get(id);
    if (!session || session.closing) throw new SessionError(404, `There is no open session ${id}.`);
    session.touch();
    return session;
  }

  get(id: string): SessionInfo {
    return this.live(id).info();
  }

  surface(id: string): Surface {
    return this.live(id).surface;
  }

  /** Start a turn, or queue it with `queue`. Returns its number and a promise of its outcome. */
  prompt(id: string, prompt: string, options: { queue?: boolean } = {}): { turn: number; queued: boolean; done: Promise<TurnOutcome> } {
    const session = this.live(id);
    if (session.running) {
      if (!options.queue) throw new SessionError(409, `Session ${id} is running turn ${session.running.turn}; wait for it, interrupt it, or send with queue: true.`);
      if (session.queue.length >= (this.options.maxQueue ?? 8)) throw new SessionError(429, `Session ${id} already has ${session.queue.length} prompts queued.`);
      const turn = ++session.turns;
      let resolveOutcome!: (outcome: TurnOutcome) => void;
      const done = new Promise<TurnOutcome>((resolveIt) => { resolveOutcome = resolveIt; });
      session.queue.push({ turn, prompt, resolve: resolveOutcome });
      this.keep(session, turn, done);
      return { turn, queued: true, done };
    }
    const turn = ++session.turns;
    const done = this.start(session, turn, prompt);
    this.keep(session, turn, done);
    return { turn, queued: false, done };
  }

  /** The outcome of a turn this session ran recently. */
  outcome(id: string, turn: number): Promise<TurnOutcome> | undefined {
    return this.live(id).outcomes.get(turn);
  }

  private keep(session: ManagedSession, turn: number, done: Promise<TurnOutcome>): void {
    session.outcomes.set(turn, done);
    while (session.outcomes.size > KEPT_OUTCOMES) session.outcomes.delete(session.outcomes.keys().next().value!);
  }

  private start(session: ManagedSession, turn: number, prompt: string): Promise<TurnOutcome> {
    const controller = new AbortController();
    const startedAt = new Date().toISOString();
    const done = (async (): Promise<TurnOutcome> => {
      try {
        const result: RunResult = await session.surface.lether.run(prompt, controller.signal);
        return {
          turn, status: controller.signal.aborted ? "interrupted" : "completed",
          text: result.text, complete: result.complete, rounds: result.rounds, problems: result.problems,
          ...(result.questions ? { questions: result.questions } : {}),
          ...(result.stopped ? { stopped: result.stopped } : {}),
          ...(result.cutOff ? { cutOff: result.cutOff } : {}),
          startedAt, finishedAt: new Date().toISOString(),
        };
      } catch (cause) {
        return {
          turn, status: controller.signal.aborted ? "interrupted" : "failed",
          text: "", complete: false, rounds: 0, problems: [],
          error: clip(cause instanceof Error ? cause.message : String(cause), 500),
          startedAt, finishedAt: new Date().toISOString(),
        };
      }
    })();
    session.running = { turn, startedAt, controller, done };
    void done.then((outcome) => {
      session.lastResult = outcome;
      session.running = undefined;
      session.touch();
      const next = session.queue.shift();
      if (next && !session.closing) {
        void this.start(session, next.turn, next.prompt).then(next.resolve);
      }
    });
    return done;
  }

  /** Stop the running turn and drop the queue. Open approvals are denied so the turn can stop. */
  interrupt(id: string): { interrupted: boolean; dropped: number } {
    const session = this.live(id);
    return this.stopTurns(session, "The turn was interrupted.");
  }

  private stopTurns(session: ManagedSession, reason: string): { interrupted: boolean; dropped: number } {
    const dropped = session.queue.splice(0);
    const now = new Date().toISOString();
    for (const item of dropped) {
      item.resolve({ turn: item.turn, status: "interrupted", text: "", complete: false, rounds: 0, problems: [], error: "Interrupted before it started.", startedAt: now, finishedAt: now });
    }
    const running = session.running;
    if (running && !running.controller.signal.aborted) {
      running.controller.abort(new Error(reason));
      session.surface.interactions.cancelAll(reason);
      return { interrupted: true, dropped: dropped.length };
    }
    return { interrupted: false, dropped: dropped.length };
  }

  pending(id: string): PendingInteraction[] {
    const session = this.live(id);
    session.lastPolled = Date.now();
    return session.surface.interactions.pending();
  }

  private get unattendedMs(): number {
    return this.options.unattendedMs ?? 60_000;
  }

  /**
   * Cancel what waits on a person once no client has been attached for
   * `unattendedMs`, so a client that went away mid-approval does not leave
   * the turn (and the session, which never idles out while it waits) stuck.
   */
  private watchUnattended(session: ManagedSession): void {
    const limit = this.unattendedMs;
    if (limit <= 0 || session.unattended || session.closing) return;
    const check = (): void => {
      session.unattended = undefined;
      if (session.closing || !session.surface.interactions.pending().length) return;
      const quiet = Date.now() - Math.max(session.lastPolled, session.lastDetached);
      if (session.streams > 0 || quiet < limit) {
        session.unattended = setTimeout(check, session.streams > 0 ? limit : limit - quiet);
        session.unattended.unref();
        return;
      }
      session.surface.interactions.cancelAll(`no client was attached to this letherd session for ${Math.round(limit / 1000)} s to answer it`);
    };
    session.unattended = setTimeout(check, limit);
    session.unattended.unref();
  }

  /** Count an open event stream, so the session is not closed as idle under it. Returns the release. */
  holdStream(id: string): () => void {
    const session = this.live(id);
    session.streams++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      session.streams--;
      session.touch();
      if (session.streams === 0) {
        session.lastDetached = Date.now();
        this.watchUnattended(session);
      }
    };
  }

  async close(id: string, reason = "The session was closed."): Promise<boolean> {
    const session = this.sessions.get(id);
    if (!session) return false;
    session.closing ??= (async () => {
      if (session.unattended) clearTimeout(session.unattended);
      this.stopTurns(session, reason);
      const running = session.running?.done;
      // Give an interrupted turn a moment to unwind before its session is disposed under it.
      if (running) await Promise.race([running, new Promise((resolveWait) => setTimeout(resolveWait, 10_000).unref())]);
      try {
        // Closed first, so an approval a thread asks for while the session is disposed is denied
        // at once instead of holding the dispose up (`surface.close` only cancels what is open).
        session.surface.interactions.close(reason);
        await session.surface.close(reason);
      } finally {
        this.sessions.delete(id);
      }
    })();
    await session.closing;
    return true;
  }

  private async sweep(idleMs: number): Promise<void> {
    const now = Date.now();
    for (const session of [...this.sessions.values()]) {
      if (session.closing || session.running || session.queue.length || session.streams > 0) continue;
      if (session.surface.interactions.pending().length) continue;
      if (now - session.lastActive >= idleMs) await this.close(session.id, "The session was idle.").catch(() => undefined);
    }
  }

  get size(): number {
    return this.sessions.size;
  }

  /** Close every session and stop the idle timer. */
  async closeAll(reason = "The daemon is shutting down."): Promise<void> {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await Promise.allSettled([...this.sessions.keys()].map((id) => this.close(id, reason)));
  }
}
