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
import { ToolPermissionDeferred, type IGloveRunnable } from "glove-core";
import type { AgentHandlerContext } from "glove-foundry";
import type { LetherEvent, LetherEventOf } from "lether";
import { z } from "zod";
import { connect, LetherdError, type LetherdClient } from "../client.js";
import { ConversationFileStore } from "./conversation-store.js";

/** Where the run's process finds `daemon.json`: set by `startFoundryBridge` for the runtime's children. */
export const DAEMON_HOME_ENV = "LETHER_DAEMON_HOME";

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

/** Ask Foundry about one Lether approval and answer Lether with the decision. */
async function decide(glove: IGloveRunnable, client: LetherdClient, sessionId: string, event: ApprovalRequested): Promise<void> {
  let allowed = false;
  let note: string;
  try {
    allowed = await glove.displayManager.pushAndWait<unknown, boolean>({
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
    }) === true;
    note = allowed ? "Approved in Foundry." : "Denied in Foundry.";
  } catch (cause) {
    // Foundry suspends a run whose approval waits past `approvals.waitMs`. A Lether turn cannot
    // suspend at a call and resume in another process, so the call is denied instead.
    note = cause instanceof ToolPermissionDeferred
      ? "No decision came within Foundry's approval wait, so the call was denied."
      : "The Foundry approval failed, so the call was denied.";
  }
  await client.respond(sessionId, event.id, { decision: allowed ? "allow" : "deny", note }).catch(() => undefined);
}

export async function runLetherTurn(glove: IGloveRunnable, ctx: AgentHandlerContext): Promise<string> {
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
  const watcher = (async () => {
    for await (const event of client.events(sessionId, { after, signal: watching.signal })) {
      if ((event as LetherEvent).type === "approval.requested") decisions.push(decide(glove, client, sessionId, event as ApprovalRequested));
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
  }
}
