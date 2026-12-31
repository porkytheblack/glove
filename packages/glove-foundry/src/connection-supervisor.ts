import { Effect } from "effect";
import type { FoundryAccountSessionAdapter, FoundryAgentApplication } from "./capabilities.js";
import type {
  ApplicationConnectionState,
  FoundryApplicationConnection,
} from "./connection.js";
import type { AccountReference, InboundRoute } from "./domain.js";
import { asHost, asOwnerOf } from "./factories/process-env.js";
import { settledWithin } from "./settled.js";
import { answeringFor, isStopping, messageOf, onItsOwn } from "./uncaught.js";

export interface DesiredApplicationConnection {
  readonly id: string;
  readonly application: FoundryAgentApplication;
  readonly connection: FoundryApplicationConnection;
  readonly definitionId: string;
  readonly workspaceId: string;
  readonly account?: AccountReference;
  readonly routes: ReadonlyArray<InboundRoute>;
  readonly accountSessions?: FoundryAccountSessionAdapter;
}

interface RunningConnection {
  desired: DesiredApplicationConnection;
  controller: AbortController;
  task: Promise<void>;
}

export interface ApplicationConnectionSupervisorOptions {
  readonly receive: (input: {
    readonly routeId: string;
    readonly eventId: string;
    readonly threadKey: string;
    readonly conversationKey?: string;
    readonly conversationScope?: "route" | "agent";
    readonly awaitCompletion?: boolean;
    readonly signal?: AbortSignal;
    readonly raw: unknown;
  }) => Promise<void>;
  readonly emit: (event: {
    readonly type: string;
    readonly data: unknown;
  }) => void;
  /** Hears of an uncaught error in the code of a connection, or in what it left behind when it ended. */
  readonly uncaught?: (cause: unknown, connectionId: string) => void;
  /** Takes the secrets out of what a connection failed with, before it is told and served. */
  readonly redact?: (text: string) => string;
}

/** How long a connection that broke may take to let go of what it holds before the next one opens. */
const LET_GO_MS = 5_000;
/** One that was open for this long before it broke is opened again as soon as one that never broke. */
const STEADY_MS = 60_000;

function routeSignature(routes: ReadonlyArray<InboundRoute>): string {
  return routes.map((route) => route.id).sort().join("\0");
}

/**
 * Purpose-built in-process supervisor. The public API only sees application
 * connections; a deployment backend may replace this implementation without
 * changing application definitions.
 */
export class ApplicationConnectionSupervisor {
  private readonly running = new Map<string, RunningConnection>();
  private readonly states = new Map<string, ApplicationConnectionState>();
  private closed = false;

  constructor(private readonly options: ApplicationConnectionSupervisorOptions) {}

  list(): ReadonlyArray<ApplicationConnectionState> {
    return [...this.states.values()].map((state) => ({
      ...state,
      routeIds: [...state.routeIds],
    }));
  }

  async reconcile(desired: ReadonlyArray<DesiredApplicationConnection>): Promise<void> {
    const wanted = new Map(desired.map((item) => [item.id, item]));
    for (const [id, running] of this.running) {
      const next = wanted.get(id);
      if (
        !next ||
        next.connection !== running.desired.connection ||
        routeSignature(next.routes) !== routeSignature(running.desired.routes)
      ) {
        await this.stop(id);
        if (!next) this.states.delete(id);
      }
    }
    for (const item of desired) {
      if (!this.running.has(item.id)) this.start(item);
    }
  }

  async reconnect(id: string): Promise<void> {
    const current = this.running.get(id)?.desired;
    if (!current) throw new Error(`Application connection "${id}" was not found.`);
    await this.stop(id);
    this.start(current);
  }

  /**
   * Stop every connection for good. A reconcile still in flight (a run's
   * playbook sync, an installation change) must not start a connection after
   * this: nothing would stop it, and a provider connection runs until it is
   * interrupted, so the process could never exit. One that never lets go is
   * left to itself after a while.
   */
  async stopAll(): Promise<void> {
    this.closed = true;
    await settledWithin([...this.running.keys()].map((id) => this.stop(id)), LET_GO_MS);
  }

  private start(desired: DesiredApplicationConnection): void {
    if (this.closed) return;
    const controller = new AbortController();
    // Whatever set it off, the connection goes on when that is over.
    const task = onItsOwn(() => this.run(desired, controller.signal)).finally(() => {
      const current = this.running.get(desired.id);
      if (current?.controller === controller) this.running.delete(desired.id);
    });
    this.running.set(desired.id, { desired, controller, task });
  }

  private async stop(id: string): Promise<void> {
    const running = this.running.get(id);
    if (!running) return;
    running.controller.abort();
    await running.task.catch(() => undefined);
    this.running.delete(id);
    this.update(running.desired, {
      status: "disconnected",
      disconnectedAt: new Date().toISOString(),
    });
  }

  private async run(
    desired: DesiredApplicationConnection,
    signal: AbortSignal,
  ): Promise<void> {
    let attempts = 0;
    let failures = 0;
    while (!signal.aborted) {
      attempts += 1;
      this.update(desired, {
        status: attempts === 1 ? "connecting" : "reconnecting",
        attempts,
      });
      let ready = false;
      let readyAt = 0;
      let over = false;
      // An uncaught error in its code, as from a socket whose "error" event
      // nobody listens for, is the end of this connection, not of the process.
      const broken = new AbortController();
      let breaks!: (cause: unknown) => void;
      const uncaught = new Promise<never>((_resolve, reject) => { breaks = reject; });
      uncaught.catch(() => undefined);
      const attempt = AbortSignal.any([signal, broken.signal]);
      let work: Promise<void> | undefined;
      const open = (): Promise<void> => {
        const program = desired.connection.connect({
          applicationId: desired.application.id,
          connectionId: desired.connection.id,
          definitionId: desired.definitionId,
          workspaceId: desired.workspaceId,
          ...(desired.account ? { account: desired.account } : {}),
          routes: desired.routes,
          signal: attempt,
          ready: () => Effect.sync(() => {
            if (ready || over) return;
            ready = true;
            readyAt = Date.now();
            this.update(desired, {
              status: "connected",
              attempts,
              connectedAt: new Date().toISOString(),
              error: "",
            });
          }),
          receive: (input) => Effect.tryPromise({
            try: () => asHost(async () => {
              if (!desired.routes.some((route) => route.id === input.route.id)) {
                throw new Error(
                  `Connection "${desired.id}" emitted through inactive route "${input.route.id}".`,
                );
              }
              if (!over) this.update(desired, {
                status: ready ? "connected" : "connecting",
                attempts,
                lastEventAt: new Date().toISOString(),
              });
              await onItsOwn(() => this.options.receive({
                routeId: input.route.id,
                eventId: input.eventId,
                threadKey: input.threadKey,
                ...(input.conversationKey ? { conversationKey: input.conversationKey } : {}),
                ...(input.conversationScope ? { conversationScope: input.conversationScope } : {}),
                ...(input.awaitCompletion ? { awaitCompletion: true, signal: attempt } : {}),
                raw: input.raw,
              }));
            }),
            catch: (cause) => cause,
          }).pipe(Effect.orDie),
          ...(desired.account && desired.accountSessions
            ? {
                withAccountSession: <A>(
                  operation: string,
                  use: (session: unknown) => Effect.Effect<A, unknown, never>,
                ) => desired.accountSessions!.withSession({
                  accountId: desired.account!.id,
                  operation,
                  agentId: `connection:${desired.id}`,
                  conversationId: `connection:${desired.id}`,
                  workspaceId: desired.workspaceId,
                }, use),
              }
            : {}),
        });
        return Effect.runPromise(program as Effect.Effect<void, unknown>, { signal: attempt });
      };
      try {
        work = answeringFor((cause) => {
          if (isStopping(cause, attempt)) return;
          this.options.uncaught?.(cause, desired.id);
          breaks(cause);
          // Its code works in the environment that it belongs to. What it hands over comes back to Foundry's.
        }, () => asOwnerOf([desired.connection, desired.application], open));
        await Promise.race([work, uncaught]);
        if (signal.aborted) break;
        throw new Error("Provider connection ended.");
      } catch (cause) {
        if (signal.aborted) break;
        this.update(desired, {
          status: "failed",
          attempts,
          disconnectedAt: new Date().toISOString(),
          error: this.options.redact?.(messageOf(cause)) ?? messageOf(cause),
        });
      } finally {
        over = true;
        broken.abort();
        if (work) await settledWithin([work], LET_GO_MS);
      }
      // It can have been stopped meanwhile.
      if (signal.aborted) break;
      failures = ready && Date.now() - readyAt >= STEADY_MS ? 1 : failures + 1;
      const backoffMs = Math.min(30_000, 250 * 2 ** Math.min(failures - 1, 7));
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, backoffMs);
        signal.addEventListener("abort", () => {
          clearTimeout(timer);
          resolve();
        }, { once: true });
      });
    }
  }

  private update(
    desired: DesiredApplicationConnection,
    patch: Partial<ApplicationConnectionState>,
  ): void {
    const prior = this.states.get(desired.id);
    const state: ApplicationConnectionState = Object.freeze({
      id: desired.id,
      applicationId: desired.application.id,
      connectionId: desired.connection.id,
      definitionId: desired.definitionId,
      workspaceId: desired.workspaceId,
      ...(desired.account ? { accountId: desired.account.id } : {}),
      routeIds: Object.freeze(desired.routes.map((route) => route.id).sort()),
      status: patch.status ?? prior?.status ?? "disconnected",
      attempts: patch.attempts ?? prior?.attempts ?? 0,
      ...(patch.connectedAt ?? prior?.connectedAt
        ? { connectedAt: patch.connectedAt ?? prior?.connectedAt }
        : {}),
      ...(patch.disconnectedAt ?? prior?.disconnectedAt
        ? { disconnectedAt: patch.disconnectedAt ?? prior?.disconnectedAt }
        : {}),
      ...(patch.lastEventAt ?? prior?.lastEventAt
        ? { lastEventAt: patch.lastEventAt ?? prior?.lastEventAt }
        : {}),
      ...(patch.error !== undefined
        ? patch.error ? { error: patch.error } : {}
        : prior?.error ? { error: prior.error } : {}),
    });
    this.states.set(desired.id, state);
    onItsOwn(() => this.options.emit({
      type: `application.connection.${state.status}`,
      data: state,
    }));
  }
}
