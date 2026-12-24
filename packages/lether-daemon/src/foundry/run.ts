/**
 * A Foundry run of the `lether` definition: one Lether turn, played by
 * letherd, reported to Foundry.
 *
 * Foundry starts every run in a fresh child process and wants to own the
 * agent loop there. Lether's loop cannot live in that process: its session
 * (workbench, shell sessions, language servers, MCP servers, watchers, the
 * ledger and the completion gate) is long-lived and sits in letherd. So the
 * run does not call `ctx.defaultRun()`. It finds or opens the daemon session
 * for its conversation, gives it the message, and while the turn runs it
 * turns each Lether approval into a Foundry approval through the run's own
 * display manager (the same path `requiresPermission` takes), then answers
 * Lether with Foundry's decision. Cancelling or steering the run interrupts
 * the Lether turn.
 */
import type { IGloveRunnable } from "glove-core";
import { FOUNDRY_APPROVAL_DIRECTORY_ENV, FoundryApprovalDisplayManager, type AgentHandlerContext } from "glove-foundry";
import type { LetherEvent, LetherEventOf } from "lether";
import { z } from "zod";
import { connect, LetherdError, type LetherdClient } from "../client.js";
import { ConversationFileStore } from "./conversation-store.js";

/** Where the run's process finds `daemon.json`: set by `startFoundryBridge` for the runtime's children. */
export const DAEMON_HOME_ENV = "LETHER_DAEMON_HOME";

/** How long a Foundry approval stays open for a decision: set by `startFoundryBridge` from its `approvalWaitMs`. */
export const APPROVAL_WAIT_ENV = "LETHER_FOUNDRY_APPROVAL_WAIT_MS";

const DEFAULT_APPROVAL_WAIT_MS = 10 * 60_000;

function approvalWaitMs(): number {
  const value = Number(process.env[APPROVAL_WAIT_ENV]);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_APPROVAL_WAIT_MS;
}

/** What a Foundry instance of `lether` carries: the checkout it works on. */
export const instanceContextSchema = z.object({
  root: z.string().min(1).max(4096),
  mode: z.enum(["plan", "default", "accept-edits", "auto"]).optional(),
  trust: z.enum(["stored", "trusted", "untrusted"]).optional(),
  model: z.string().min(1).max(200).optional(),
}).passthrough();

export type LetherInstanceContext = z.infer<typeof instanceContextSchema>;

export function daemonHome(): string {
  const home = process.env[DAEMON_HOME_ENV];
  if (!home) throw new Error(`${DAEMON_HOME_ENV} is not set; the lether definition runs only under letherd's Foundry bridge.`);
  return home;
}

const labelFor = (conversationId: string): string => `foundry:${conversationId}`.slice(0, 200);

/** The daemon session for this conversation: the open one, or a new one continuing the saved Lether session. */
async function sessionFor(client: LetherdClient, store: ConversationFileStore, conversationId: string, context: LetherInstanceContext): Promise<string> {
  const label = labelFor(conversationId);
  const open = (await client.listSessions({ label }))[0];
  if (open) return open.id;
  const resume = store.letherSessionId();
  const create = (withResume: boolean) => client.createSession({
    root: context.root, label,
    ...(context.mode ? { mode: context.mode } : {}),
    ...(context.trust ? { trust: context.trust } : {}),
    ...(context.model ? { model: context.model } : {}),
    ...(withResume && resume ? { resume } : {}),
  });
  let created;
  try {
    created = await create(true);
  } catch (cause) {
    // The saved session may be gone, or the daemon may not persist sessions: start a new one.
    if (!(resume && cause instanceof LetherdError && cause.status === 400)) throw cause;
    created = await create(false);
  }
  if (created.letherSessionId) store.setLetherSessionId(created.letherSessionId);
  return created.id;
}

type ApprovalRequested = LetherEventOf<"approval.requested">;

const SETTLED_NOTES: Record<string, string> = {
  approved: "Approved in Foundry.",
  denied: "Denied in Foundry.",
  expired: "No decision came in Foundry within its approval wait, so the call was denied.",
  cancelled: "The Foundry run was cancelled before anyone decided, so the call was denied.",
};

/**
 * Ask Foundry about one Lether approval and answer Lether with the decision.
 *
 * A Lether turn cannot suspend at a call and resume in another process, so the approval is
 * never durable here: it expires after the bridge's wait, and it is cancelled in Foundry as
 * soon as Lether settles the request some other way (its own timeout, an interrupt, another
 * client), so Foundry never shows a pending approval nobody can act on any more.
 */
async function decide(ctx: AgentHandlerContext, client: LetherdClient, sessionId: string, event: ApprovalRequested, settled: AbortSignal): Promise<void> {
  const waitMs = approvalWaitMs();
  let status = "failed";
  const manager = new FoundryApprovalDisplayManager({
    directory: process.env[FOUNDRY_APPROVAL_DIRECTORY_ENV],
    runId: ctx.runId,
    definitionId: ctx.definitionId,
    agentId: ctx.agentId,
    conversationId: ctx.conversationId,
    workspaceId: ctx.workspaceId,
    signal: AbortSignal.any([ctx.signal, settled]),
    emit: (emitted) => {
      if (emitted.type === "foundry.approval.settled") {
        const data = emitted.data as { status?: unknown } | undefined;
        if (typeof data?.status === "string") status = data.status;
      }
      ctx.emit(emitted);
    },
    policy: { durable: false, waitMs, expiresAfterMs: waitMs },
  });
  const allowed = await manager.pushAndWait<unknown, boolean>({
    renderer: "permission_request",
    input: {
      toolName: event.tool,
      // Bounded and redacted by Lether already: what a person needs to decide, never the raw call.
      toolInput: {
        description: event.description,
        ...(event.command !== undefined ? { command: event.command } : {}),
        paths: event.paths,
        kind: event.kind,
        reason: event.reason,
        lether: { session: sessionId, request: event.id, thread: event.thread },
      },
      ...(event.call ? { toolCallId: event.call } : {}),
    },
  }).catch(() => false) === true;
  // Lether already settled it: answering again would only be refused.
  if (settled.aborted) return;
  const note = allowed ? SETTLED_NOTES.approved! : SETTLED_NOTES[status] ?? "The Foundry approval failed, so the call was denied.";
  // Only a person's decision in Foundry is an answer; an approval that expired, was cancelled or
  // failed withdraws this one request, so the model is not told that someone refused the call.
  if (allowed || status === "denied") await client.respond(sessionId, event.id, { decision: allowed ? "allow" : "deny", note }).catch(() => undefined);
  else await client.cancel(sessionId, event.id, note).catch(() => undefined);
}

export async function runLetherTurn(_glove: IGloveRunnable, ctx: AgentHandlerContext): Promise<string> {
  const home = daemonHome();
  const store = new ConversationFileStore(home, ctx.conversationId);
  if (ctx.eventTurn && !ctx.messageText.trim()) {
    // A run Foundry started for events alone, such as a decision on an approval that had
    // already been denied in Lether when Foundry's wait ran out: there is no turn to resume.
    return "Nothing to resume: the Lether turn that asked has already ended.";
  }
  const parsed = instanceContextSchema.safeParse(ctx.agentInstance.context ?? {});
  if (!parsed.success) throw new Error("This lether instance has no valid context: set context.root to a project directory letherd allows.");
  const client = connect({ home });
  const sessionId = await sessionFor(client, store, ctx.conversationId, parsed.data);
  const after = (await client.getSession(sessionId)).lastSeq;

  const watching = new AbortController();
  const decisions: Array<Promise<void>> = [];
  const open = new Map<string, AbortController>();
  const watcher = (async () => {
    for await (const event of client.events(sessionId, { after, signal: watching.signal })) {
      const typed = event as LetherEvent;
      if (typed.type === "approval.requested") {
        const settled = new AbortController();
        open.set(typed.id, settled);
        decisions.push(decide(ctx, client, sessionId, typed as ApprovalRequested, settled.signal)
          .finally(() => open.delete(typed.id)));
      } else if (typed.type === "approval.resolved") {
        open.get(typed.id)?.abort();
      }
    }
  })().catch(() => undefined);

  const onAbort = () => { void client.interrupt(sessionId).catch(() => undefined); };
  ctx.signal.addEventListener("abort", onAbort, { once: true });
  try {
    const outcome = await client.run(sessionId, ctx.messageText, { queue: true });
    const text = outcome.status === "completed"
      ? outcome.text
      : outcome.status === "interrupted" ? "The Lether turn was interrupted." : `The Lether turn failed: ${outcome.error ?? "unknown error"}`;
    await store.appendMessages([
      { sender: "user", text: ctx.messageText },
      { sender: "agent", text },
    ]);
    await store.incrementTurn();
    if (outcome.status === "failed") throw new Error(text);
    return text;
  } finally {
    ctx.signal.removeEventListener("abort", onAbort);
    watching.abort();
    await watcher;
    // The turn is over: nothing will act on a decision any more, so close what is still open in Foundry.
    for (const settled of open.values()) settled.abort();
    await Promise.allSettled(decisions);
  }
}
