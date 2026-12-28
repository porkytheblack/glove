import type { Browser } from "playwright-core";
import type { BrowserSession, Browsers, CreateSandboxOptions, CreateSessionOptions, Sandbox, Sandboxes } from "@kuiper-sh/sdk";
import { createSandboxAdapter, ExecutionError, type SandboxBackend, type SandboxScopeOptions } from "./sandbox";
import { cdpBrowser, type BrowserRequest, type CdpHandOff, type CdpSession, type CdpSessionSource } from "./cdp";
import type { BrowserAdapter, SandboxAdapter } from "./types";

/*
 * Kuiper's browsers and sandboxes, through @kuiper-sh/sdk. A Kuiper session
 * or sandbox belongs to the project, not to the process that made it: any
 * process holding the project's gateway key can find it again by ID. So a
 * Foundry run mounts these directly in `configure`, without a Station
 * daemon, and the next run picks up what this one kept.
 */

/** A request the browser is about to make, for the host's guard. */
export type KuiperBrowserRequest = BrowserRequest;

/** A browser handed to a person: a login, a CAPTCHA, a second factor. */
export interface KuiperHandOff {
  readonly sessionId: string;
  /** What the agent needs the person to do there. */
  readonly reason: string;
  /** Kuiper's interactive live view: it takes clicks and keys. Send it to that person only. */
  readonly url: string;
  /** The view-only live view, for watching. */
  readonly viewUrl: string | null;
  readonly page: { readonly url: string; readonly title: string };
}

export interface KuiperBrowserOptions {
  /** `kuiper.browsers` from @kuiper-sh/sdk. */
  browsers: Pick<Browsers, "create" | "get">;
  /** Sessions this scope may use: the IDs an earlier scope's `resourceIds()` returned, saved by the host. */
  sessionIds?: readonly string[];
  /** How many sessions the scope may hold. Default 1. */
  maxSessions?: number;
  /**
   * What every session this scope opens is made with: a profile to start from
   * and save to, timeouts, recording. Host configuration, never model input.
   */
  session?: CreateSessionOptions;
  /**
   * When the scope closes: `release` (the default) ends every session it
   * holds, saving a persisted profile; `hibernate` saves each one's state and
   * gives its browser back; `keep` leaves them as they are, for a later scope
   * or a person using the live view. Kuiper's `inactivityTimeout` with
   * `kuiper.onInactive: "hibernate"` then hibernates a kept session once
   * nobody uses it.
   */
  cleanup?: "release" | "hibernate" | "keep";
  /**
   * Called for every HTTP request the browser makes while this scope is
   * connected, and for its pages' WebSockets, before they leave. Return false
   * to block one. See `CdpBrowserOptions.guard` for what it covers.
   */
  guard?: (request: KuiperBrowserRequest) => boolean | Promise<boolean>;
  /** A CSS selector. While something on the page matches it, the model gets nothing from that page. See `CdpBrowserOptions.hideWhile`. */
  hideWhile?: string;
  /** Adds `browser.handOff`: the host delivers the live view to the person. */
  onHandOff?: (handOff: KuiperHandOff) => void | Promise<void>;
  /** Called when the scope makes a session, with the SDK's session: save its `id` and `profileId`. */
  onOpen?: (session: BrowserSession) => void | Promise<void>;
  /** Adds `browser.evaluate`: JavaScript inside the page. */
  allowEvaluate?: boolean;
  /** Bound on observations and results, in characters. Default 32768. */
  maxResultChars?: number;
  /** Per action, in ms. Default 15000. */
  actionTimeoutMs?: number;
  /** Trusted transport for tests. Default: Playwright over CDP. */
  connect?: (websocketUrl: string) => Promise<Browser>;
}

/** An SDK error that came back from the gateway (a 4xx) is definitive; anything else may have happened. */
function fromKuiper(error: unknown, what: string): ExecutionError {
  if (error instanceof ExecutionError) return error;
  const status = typeof (error as { status?: unknown })?.status === "number" ? (error as { status: number }).status : 0;
  const code = typeof (error as { code?: unknown })?.code === "string" ? (error as { code: string }).code : "unavailable";
  const message = error instanceof Error ? error.message : `${what} failed.`;
  return status >= 400 && status < 500
    ? new ExecutionError(code, `${what}: ${message}`)
    : new ExecutionError(code, `${what} ended without a clear outcome: ${message}`, "unknown");
}

const ended = (session: BrowserSession) => session.status === "released" || session.status === "failed";

/**
 * A Glove browser adapter on Kuiper's browsers: `cdpBrowser` with Kuiper as
 * the source of its sessions. Mount it with `mountBrowser` for
 * `execute_browser`; one adapter per run.
 */
export function kuiperBrowser(options: KuiperBrowserOptions): BrowserAdapter {
  // The SDK's session objects, once found: they carry the live views and the lifecycle calls.
  const known = new Map<string, BrowserSession>();
  const find = async (sessionId: string): Promise<BrowserSession> => {
    const cached = known.get(sessionId);
    if (cached) return cached;
    let session: BrowserSession;
    try { session = await options.browsers.get(sessionId); } catch (error) { throw fromKuiper(error, "Finding the browser"); }
    known.set(sessionId, session);
    return session;
  };
  const cdp = (session: BrowserSession): CdpSession => ({
    id: session.id,
    // Connecting to a hibernated session resumes it, same ID, cookies and tabs.
    websocketUrl: session.websocketUrl,
    ...(ended(session) ? { ended: session.releaseReason ?? session.status } : {}),
  });
  const cleanup = options.cleanup ?? "release";

  const sessions: CdpSessionSource = {
    async open() {
      let session: BrowserSession;
      try { session = await options.browsers.create(options.session ?? {}); } catch (error) { throw fromKuiper(error, "Opening a browser"); }
      known.set(session.id, session);
      await options.onOpen?.(session);
      return cdp(session);
    },
    get: async (sessionId) => cdp(await find(sessionId)),
    async release(sessionId) {
      try { await (await find(sessionId)).release(); } catch (error) { throw fromKuiper(error, "Closing the browser"); }
    },
    async settle(sessionId) {
      if (cleanup === "keep") return;
      const session = known.get(sessionId) ?? await options.browsers.get(sessionId);
      if (ended(session)) return;
      if (cleanup === "release") await session.release();
      else if (session.status === "live") await session.hibernate();
    },
    ...(options.onHandOff ? {
      async handOff(sessionId: string, { reason, page }: CdpHandOff) {
        const session = await find(sessionId);
        try { await session.refresh(); } catch (error) { throw fromKuiper(error, "Reading the browser"); }
        const url = session.interactiveDebugUrl;
        if (!url) throw new ExecutionError("unsupported", "This browser has no live view to hand over.");
        await options.onHandOff!({ sessionId, reason, url, viewUrl: session.debugUrl, page });
        return { note: "The person has a live view of this browser. Stop using it, tell them what you need, and carry on when they say they're done." };
      },
    } : {}),
  };

  return cdpBrowser({
    name: "kuiper",
    sessions,
    ...(options.sessionIds ? { sessionIds: options.sessionIds } : {}),
    ...(options.maxSessions !== undefined ? { maxSessions: options.maxSessions } : {}),
    ...(options.guard ? { guard: options.guard } : {}),
    ...(options.hideWhile !== undefined ? { hideWhile: options.hideWhile } : {}),
    ...(options.allowEvaluate ? { allowEvaluate: true } : {}),
    ...(options.maxResultChars !== undefined ? { maxResultChars: options.maxResultChars } : {}),
    ...(options.actionTimeoutMs !== undefined ? { actionTimeoutMs: options.actionTimeoutMs } : {}),
    ...(options.connect ? { connect: options.connect } : {}),
    descriptions: {
      open: "Open a browser (a real Chrome on Kuiper) and return its id. It starts with the logins the host gave it. Use the one you have when sessions() lists one.",
      handOff: "Give this browser to the person for a step only they should do: signing in, a CAPTCHA, a second factor. They get a live view to use it; you never see what they type. Stop using the browser and tell them what you need; carry on when they say they're done.",
      close: "Close the browser when the errand is done. Logins it picked up are saved for next time.",
    },
    reconcile: `They were to be ${cleanup === "hibernate" ? "hibernated" : "released"}: list the project's sessions (kuiper browsers sessions) and reconcile.`,
  });
}

// ── Sandboxes ───────────────────────────────────────────────────────────────

export interface KuiperSandboxOptions extends Omit<SandboxScopeOptions, "backend"> {
  /** `kuiper.sandboxes` from @kuiper-sh/sdk. */
  sandboxes: Pick<Sandboxes, "create" | "get">;
  /**
   * What `create` makes: image (`kuiper/coding`…), size, timeouts, env.
   * Host configuration, never model input. For a sandbox that waits between
   * runs, set `inactivityTimeoutMs` and `onInactive: "hibernate"`.
   */
  sandbox?: CreateSandboxOptions;
  /** Where relative paths and commands start. Default `/workspace`. */
  workdir?: string;
  /** Called when the scope makes a sandbox: save its `id` for the next scope. */
  onCreate?: (sandbox: Sandbox) => void | Promise<void>;
}

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/** The SandboxBackend behind `kuiperSandbox`, for hosts that build their own scope. */
export function kuiperSandboxBackend(options: Pick<KuiperSandboxOptions, "sandboxes" | "sandbox" | "workdir" | "onCreate">): SandboxBackend {
  const workdir = (options.workdir ?? "/workspace").replace(/\/+$/, "") || "/";
  const resolve = (path = "") => path.startsWith("/") ? path : path ? `${workdir}/${path}` : workdir;
  const known = new Map<string, Sandbox>();
  const runs = new Map<string, unknown>();

  async function find(sandboxId: string): Promise<Sandbox> {
    try {
      const sandbox = known.get(sandboxId) ?? await options.sandboxes.get(sandboxId);
      known.set(sandboxId, sandbox);
      return sandbox;
    } catch (error) {
      throw fromKuiper(error, "Finding the sandbox");
    }
  }
  /** A hibernated sandbox comes back, same ID and files, before anything runs in it. */
  async function live(sandboxId: string): Promise<Sandbox> {
    const sandbox = await find(sandboxId);
    if (sandbox.status === "released" || sandbox.status === "failed") {
      throw new ExecutionError("ended", `That sandbox ended (${sandbox.releaseReason ?? sandbox.status}); its files are gone.`);
    }
    if (sandbox.status === "hibernated" || sandbox.status === "hibernating") {
      try { await sandbox.resume(); } catch (error) { throw fromKuiper(error, "Resuming the sandbox"); }
    }
    return sandbox;
  }
  const summary = (sandbox: Sandbox) => ({ id: sandbox.id, status: sandbox.status, image: sandbox.image, size: sandbox.size, expiresAt: sandbox.expiresAt.toISOString() });

  return {
    name: "kuiper",
    methods: ["create", "get", "destroy", "exec", "command", "listFiles", "readFile", "writeFile", "removeFile"],
    async invoke(method, input) {
      const b = input as Record<string, any>;
      switch (method) {
        case "create": {
          let sandbox: Sandbox;
          try { sandbox = await options.sandboxes.create(options.sandbox ?? {}); } catch (error) { throw fromKuiper(error, "Creating a sandbox"); }
          known.set(sandbox.id, sandbox);
          await options.onCreate?.(sandbox);
          return summary(sandbox);
        }
        case "get": {
          const sandbox = await find(b.id);
          try { await sandbox.refresh(); } catch (error) { throw fromKuiper(error, "Reading the sandbox"); }
          return summary(sandbox);
        }
        case "destroy": {
          const sandbox = await find(b.id);
          try { await sandbox.release(); } catch (error) { throw fromKuiper(error, "Releasing the sandbox"); }
          known.delete(b.id);
          return { id: b.id, destroyed: true };
        }
        case "exec": {
          const sandbox = await live(b.id);
          let result;
          try {
            result = await sandbox.exec(["sh", "-lc", b.command], { cwd: resolve(b.cwd), timeoutMs: b.timeoutMs ?? 120000 });
          } catch (error) {
            throw fromKuiper(error, "Running the command");
          }
          // Kuiper runs it to the end; the run is kept for command() in this scope.
          const run = {
            id: result.id, status: result.timedOut ? "timed_out" : result.exitCode === 0 ? "succeeded" : "failed",
            exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr, durationMs: result.durationMs,
            finishedAt: new Date().toISOString(), ...(result.truncated ? { truncated: true } : {}),
          };
          runs.set(`${b.id}/${result.id}`, run);
          return run;
        }
        case "command": {
          const run = runs.get(`${b.id}/${b.runId}`);
          if (!run) throw new ExecutionError("not_found", "No such run in this scope; exec returns each run's output when it ends.");
          return run;
        }
        case "listFiles": {
          const sandbox = await live(b.id);
          let entries;
          try { entries = await sandbox.files.list(resolve(b.path)); } catch (error) { throw fromKuiper(error, "Listing files"); }
          const offset = b.options?.offset ?? 0, limit = b.options?.limit ?? 200;
          return { entries: entries.slice(offset, offset + limit), total: entries.length, ...(offset + limit < entries.length ? { nextOffset: offset + limit } : {}) };
        }
        case "readFile": {
          const sandbox = await live(b.id);
          let bytes: Uint8Array;
          try { bytes = await sandbox.files.read(resolve(b.path)); } catch (error) { throw fromKuiper(error, "Reading the file"); }
          const offset = b.options?.offset ?? 0, length = b.options?.length ?? 1024 * 1024;
          const chunk = bytes.subarray(offset, offset + length);
          return { base64: Buffer.from(chunk).toString("base64"), totalBytes: bytes.byteLength, ...(offset + length < bytes.byteLength ? { nextOffset: offset + length } : {}) };
        }
        case "writeFile": {
          const sandbox = await live(b.id);
          try {
            return await sandbox.files.write(resolve(b.path), Buffer.from(b.options.base64, "base64"));
          } catch (error) {
            throw fromKuiper(error, "Writing the file");
          }
        }
        case "removeFile": {
          const sandbox = await live(b.id);
          const result = await sandbox.exec(["sh", "-c", `rm -f${b.options?.recursive ? "r" : ""} -- ${quote(resolve(b.path))}`]).catch((error: unknown) => { throw fromKuiper(error, "Removing the file"); });
          if (result.exitCode !== 0) throw new ExecutionError("remove_failed", result.stderr.slice(0, 300) || "Could not remove it.");
          return { path: resolve(b.path), removed: true };
        }
        default:
          throw new ExecutionError("unsupported", `${method} isn't available on Kuiper sandboxes.`);
      }
    },
  };
}

/**
 * A Glove sandbox adapter on Kuiper's sandboxes. Mount it with
 * `mountSandbox` for `execute_sandbox`; one adapter per run.
 */
export function kuiperSandbox(options: KuiperSandboxOptions): SandboxAdapter {
  const { sandboxes, sandbox, workdir, onCreate, ...scope } = options;
  return createSandboxAdapter({ ...scope, backend: kuiperSandboxBackend({ sandboxes, sandbox, workdir, onCreate }) });
}
