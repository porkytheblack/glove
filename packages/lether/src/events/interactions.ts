/**
 * The interaction broker: turns Lether's approval prompts and `ask` questions
 * into pending items a surface answers whenever it can.
 *
 * `approve` and `ask` are what a surface passes to `createLether`. Each call
 * becomes a pending item with a stable id (and, when wired to the events
 * extension, an `approval.requested` or `question.asked` event); `respond`
 * resolves it. A policy can answer first (headless: deny everything), a
 * timeout can answer for a person who is not there, and `cancelAll` answers
 * everything still open so that no promise is left hanging.
 */
import type { LetherExtension } from "../extension.js";
import { PermissionPolicy, canonicalTool, splitCommand, type CallDescriptor, type CallKind } from "../permissions.js";
import type { Approver, Asker, UserQuestion } from "../session.js";
import type { InteractionEventSink } from "./extension.js";
import { BOUNDS } from "./schema.js";
import { makeScrub } from "./text.js";

export type ApprovalDecision = "allow" | "allow-always" | "deny";

export type ApprovalResponse = { decision: ApprovalDecision; note?: string };
/** An answer; absent or blank means the person dismissed the question. */
export type QuestionResponse = { answer?: string };
export type InteractionResponse = ApprovalResponse | QuestionResponse;

export interface PendingApproval {
  kind: "approval";
  id: string;
  thread: string;
  tool: string;
  callKind: CallKind;
  /** Exactly what would run, for a person to read: the command, or the paths. */
  description: string;
  command?: string;
  paths: string[];
  /** The call's input as bounded, redacted JSON. */
  input: string;
  /** Why the policy asked. */
  reason: string;
  /** The rule that made it ask, when one did. */
  rule?: string;
  /** Rules that would allow this call from now on; empty when no rule can. */
  alwaysAllow: string[];
  alwaysAllowNote?: string;
  /** The call as the gateway described it, for a surface that checks it against its own rules. */
  call: CallDescriptor;
  createdAt: string;
  expiresAt?: string;
}

export interface PendingQuestion {
  kind: "question";
  id: string;
  thread: string;
  question: string;
  options: string[];
  createdAt: string;
  expiresAt?: string;
}

export type PendingInteraction = PendingApproval | PendingQuestion;

/**
 * Answers a request before a person sees it. Return undefined to leave it to
 * a person. A policy that throws is treated as undefined.
 */
export type InteractionPolicy = (request: PendingInteraction) => InteractionResponse | undefined | Promise<InteractionResponse | undefined>;

export interface InteractionsOptions {
  /** Where `approval.*` and `question.*` events go: the handle `eventsExtension` returns. */
  events?: InteractionEventSink;
  /** How long a request waits for an answer, in ms; a function decides per request. Absent: no limit. */
  timeoutMs?: number | ((request: PendingInteraction) => number | undefined);
  policy?: InteractionPolicy;
  /** Called with the rules an allow-always answer asked to keep, for the surface to persist. */
  alwaysAllow?: (rules: string[], request: PendingApproval) => void | Promise<void>;
  /** Apply allow-always rules to later requests through this broker, without asking. Default true. */
  remember?: boolean;
}

export type RespondResult = { ok: true } | { ok: false; error: string };

export interface Interactions {
  approve: Approver;
  ask: Asker;
  /** Open requests, oldest first. */
  pending(): PendingInteraction[];
  /**
   * Answer one open request. `by` is who answered as the events and the model
   * are told: "user" (default) for a person, "policy" for an answer the
   * surface or its client gave on its own.
   */
  respond(id: string, response: InteractionResponse, options?: { by?: "user" | "policy" }): RespondResult;
  /**
   * End one open request without an answer, as `cancelAll` ends every one:
   * an approval is denied with `reason` as its note, a question goes
   * unanswered. For a client that failed or withdrew the request.
   */
  cancel(id: string, reason?: string): RespondResult;
  /** Called for each request that waits for a person (not for those a policy answered). */
  onRequest(listener: (request: PendingInteraction) => void): () => void;
  /** Answer every open request: approvals are denied, questions go unanswered. Returns how many. */
  cancelAll(reason?: string): number;
  /** `cancelAll`, and every later request is answered at once the same way. */
  close(reason?: string): void;
  /** Rules remembered from allow-always answers in this broker. */
  remembered(): string[];
  /** Closes the broker when the Lether is disposed. Call `cancelAll` before `dispose` for a prompt stop: see the note on `close`. */
  extension: LetherExtension;
}

/** Who answered a request. */
export type AnsweredBy = "user" | "policy" | "timeout" | "cancelled";

interface Waiting {
  request: PendingInteraction;
  timer: NodeJS.Timeout | undefined;
  settle: (response: InteractionResponse, by: AnsweredBy) => void;
}

const MAX_RULES = 20;

/** Rules that would allow `call` from now on, or why none can. */
export function rulesFor(call: CallDescriptor): { rules: string[]; note?: string } {
  const tool = canonicalTool(call.tool);
  let rules: string[];
  if (call.kind === "shell" && call.command !== undefined) {
    const split = splitCommand(call.command);
    if (split.opaque) return { rules: [], note: "The command runs text that cannot be checked against rules (substitution, eval or a here-document), so it asks every time." };
    const commands = split.commands.map((command) => command.trim().replace(/\s+/g, " "));
    // In a rule, * is a wildcard and ) ends it: a rule for such a command would allow other commands too.
    if (commands.some((command) => /[*()]/.test(command))) return { rules: [], note: "A rule for this command would also allow other commands (it contains * or parentheses); approve it once instead." };
    rules = [...new Set(commands.map((command) => `${tool}(${command})`))];
  } else if (call.paths?.length) {
    if (call.paths.some((path) => /[*?()]/.test(path))) return { rules: [], note: "A rule for these paths would also allow others (a path contains *, ? or parentheses); approve it once instead." };
    rules = [...new Set(call.paths.map((path) => `${tool}(${path})`))];
  } else {
    rules = [tool];
  }
  if (rules.length > MAX_RULES || rules.some((rule) => rule.length > BOUNDS.line)) {
    return { rules: [], note: "This call is too large to allow with rules; approve it once instead." };
  }
  // Only offer rules that would in fact allow the call under the permission policy.
  const check = new PermissionPolicy({ rules: { allow: rules }, mode: "default" }).decide(call);
  if (check.decision !== "allow") return { rules: [], note: `No rule can allow this call always: ${check.reason}` };
  return { rules };
}

function describe(call: CallDescriptor, input: unknown): string {
  if (call.tool === "integrate" && call.paths?.length === 1 && call.paths[0] === "merge") {
    const branch = (input as { branch?: unknown } | undefined)?.branch;
    return `Merge branch ${typeof branch === "string" ? branch : "of a child thread"} into your branch: commits its work and moves HEAD.`;
  }
  if (call.command !== undefined) return `Run: ${call.command}`;
  const paths = call.paths ?? [];
  if (paths.length) {
    const shown = paths.slice(0, 10).join(", ") + (paths.length > 10 ? `, and ${paths.length - 10} more` : "");
    return call.kind === "edit" ? `Change ${shown} (${call.tool})` : `${call.tool} on ${shown}`;
  }
  return `Call ${call.tool}`;
}

/** A policy that denies every approval and leaves every question unanswered: for runs with nobody present. */
export function denyAll(note = "Nobody is present to approve it."): InteractionPolicy {
  return (request) => (request.kind === "approval" ? { decision: "deny", note } : { answer: undefined });
}

/** A policy that allows approvals of the given call kinds (say, `["edit"]` for "yes to edits in this session"). */
export function allowKinds(kinds: ReadonlyArray<CallKind>): InteractionPolicy {
  const allowed = new Set(kinds);
  return (request) => (request.kind === "approval" && allowed.has(request.callKind) ? { decision: "allow", note: `${request.callKind} calls are allowed in this session.` } : undefined);
}

/** The first policy that answers wins. */
export function firstOf(...policies: InteractionPolicy[]): InteractionPolicy {
  return async (request) => {
    for (const policy of policies) {
      const response = await policy(request);
      if (response) return response;
    }
    return undefined;
  };
}

export function createInteractions(options: InteractionsOptions = {}): Interactions {
  const scrub = options.events ? options.events.scrub : makeScrub();
  const waiting = new Map<string, Waiting>();
  const listeners = new Set<(request: PendingInteraction) => void>();
  const remembered: string[] = [];
  let counter = 0;
  let closed: string | undefined;

  const timeoutFor = (request: PendingInteraction): number | undefined => {
    const value = typeof options.timeoutMs === "function" ? options.timeoutMs(request) : options.timeoutMs;
    return value !== undefined && Number.isFinite(value) && value >= 0 ? value : undefined;
  };

  const runPolicy = async (request: PendingInteraction): Promise<InteractionResponse | undefined> => {
    if (!options.policy) return undefined;
    try {
      return await options.policy(request);
    } catch {
      return undefined;
    }
  };

  /** Wait for an answer: closed, the policy, or a person (with the timeout). */
  const wait = (request: PendingInteraction, timeoutAnswer: InteractionResponse, settled: (response: InteractionResponse, by: AnsweredBy) => void): Promise<void> => {
    return new Promise<void>((resolve) => {
      let done = false;
      const entry: Waiting = {
        request,
        timer: undefined,
        settle: (response, by) => {
          if (done) return;
          done = true;
          if (entry.timer) clearTimeout(entry.timer);
          waiting.delete(request.id);
          try { settled(response, by); } finally { resolve(); }
        },
      };
      if (closed !== undefined) return entry.settle(request.kind === "approval" ? { decision: "deny", note: closed } : { answer: undefined }, "cancelled");
      void runPolicy(request).then((response) => {
        if (done) return;
        if (response && closed === undefined) return entry.settle(response, "policy");
        if (closed !== undefined) return entry.settle(request.kind === "approval" ? { decision: "deny", note: closed } : { answer: undefined }, "cancelled");
        waiting.set(request.id, entry);
        const timeout = timeoutFor(request);
        if (timeout !== undefined) {
          entry.timer = setTimeout(() => entry.settle(timeoutAnswer, "timeout"), timeout);
        }
        for (const listener of [...listeners]) {
          try { listener(request); } catch { /* a surface's listener cannot stop the request */ }
        }
      });
    });
  };

  const stamp = (request: PendingInteraction): void => {
    const timeout = timeoutFor(request);
    if (timeout !== undefined) request.expiresAt = new Date(Date.now() + timeout).toISOString();
  };

  const coveredByRemembered = (call: CallDescriptor): string | undefined => {
    if (!remembered.length) return undefined;
    const verdict = new PermissionPolicy({ rules: { allow: remembered }, mode: "default" }).decide(call);
    return verdict.decision === "allow" && verdict.rule ? verdict.rule : undefined;
  };

  const approve: Approver = async ({ thread, call, input, verdict }) => {
    const { rules, note } = rulesFor(call);
    const request: PendingApproval = {
      kind: "approval",
      id: `approval_${++counter}`,
      thread,
      tool: call.tool,
      callKind: call.kind,
      description: scrub(describe(call, input), BOUNDS.line),
      ...(call.command !== undefined ? { command: scrub(call.command, BOUNDS.line) } : {}),
      paths: (call.paths ?? []).slice(0, BOUNDS.list).map((path) => scrub(path, BOUNDS.line)),
      input: scrub(input, BOUNDS.text),
      reason: scrub(verdict.reason, BOUNDS.line),
      ...(verdict.rule ? { rule: scrub(verdict.rule, BOUNDS.id) } : {}),
      // A rule with a secret in it would have to be stored with the secret; offer none then.
      alwaysAllow: rules.every((rule) => scrub(rule, BOUNDS.line) === rule) ? rules : [],
      ...(note ? { alwaysAllowNote: note } : rules.some((rule) => scrub(rule, BOUNDS.line) !== rule) ? { alwaysAllowNote: "The command holds what looks like a secret, so no rule is offered for it." } : {}),
      call: { ...call, ...(call.paths ? { paths: [...call.paths] } : {}) },
      createdAt: new Date().toISOString(),
    };
    stamp(request);
    options.events?.emit({
      type: "approval.requested", thread: scrub(thread, BOUNDS.id), id: request.id, tool: scrub(request.tool, BOUNDS.id), kind: request.callKind,
      description: request.description, ...(request.command !== undefined ? { command: request.command } : {}), paths: request.paths,
      input: request.input, reason: request.reason, ...(request.rule ? { rule: request.rule } : {}), alwaysAllow: request.alwaysAllow,
      ...(request.alwaysAllowNote ? { alwaysAllowNote: scrub(request.alwaysAllowNote, BOUNDS.line) } : {}),
      ...(request.expiresAt ? { expiresAt: request.expiresAt } : {}),
    });
    let allowed = false;
    let reason: string | undefined;
    let answeredBy: AnsweredBy = "user";
    const finish = (response: InteractionResponse, by: AnsweredBy): void => {
      answeredBy = by;
      const decision: ApprovalDecision = "decision" in response ? response.decision : "deny";
      allowed = decision !== "deny";
      const note = "note" in response && response.note ? scrub(response.note, BOUNDS.line)
        : by === "timeout" ? "No answer came before the request timed out, so the call was denied."
        : undefined;
      // What the model is told: the note the person or policy gave, or how the request ended.
      if (allowed) reason = note;
      else if (by === "user") reason = `The user declined this call${note ? `: ${note}` : "."}`;
      else if (by === "timeout") reason = "The call was declined: no answer came before the approval request timed out.";
      else if (by === "cancelled") reason = `The call was declined: the approval request was cancelled before anyone answered${note ? ` (${note})` : ""}.`;
      else reason = `The call was declined by the surface's policy${note ? `: ${note}` : "."}`;
      options.events?.emit({
        type: "approval.resolved", thread: scrub(thread, BOUNDS.id), id: request.id, decision, by,
        ...(note ? { note } : {}), ...(decision === "allow-always" ? { alwaysAllow: request.alwaysAllow } : {}),
      });
      if (decision === "allow-always" && request.alwaysAllow.length) {
        if (options.remember !== false) for (const rule of request.alwaysAllow) if (!remembered.includes(rule)) remembered.push(rule);
        try {
          void Promise.resolve(options.alwaysAllow?.(request.alwaysAllow, request)).catch(() => undefined);
        } catch {
          // Persisting the rule is the surface's business; the call is allowed either way.
        }
      }
    };
    const kept = coveredByRemembered(call);
    if (kept && closed === undefined) {
      finish({ decision: "allow", note: `Allowed by ${kept}, kept from an earlier allow-always answer.` }, "policy");
      return true;
    }
    await wait(request, { decision: "deny" }, finish);
    // Who answered decides what the model is told next: only a person can be asked again.
    return reason || answeredBy !== "user" ? { allow: allowed, ...(reason ? { reason } : {}), answeredBy } : allowed;
  };

  const ask: Asker = async (question: UserQuestion) => {
    const request: PendingQuestion = {
      kind: "question",
      id: `question_${++counter}`,
      thread: question.thread,
      question: scrub(question.question, BOUNDS.text),
      options: (question.options ?? []).slice(0, BOUNDS.list).map((option) => scrub(option, BOUNDS.line)),
      createdAt: new Date().toISOString(),
    };
    stamp(request);
    options.events?.emit({
      type: "question.asked", thread: scrub(question.thread, BOUNDS.id), id: request.id, question: request.question, options: request.options,
      ...(request.expiresAt ? { expiresAt: request.expiresAt } : {}),
    });
    let answer: string | undefined;
    await wait(request, { answer: undefined }, (response, by) => {
      const given = "answer" in response && typeof response.answer === "string" ? response.answer.trim() : "";
      answer = given || undefined;
      options.events?.emit({
        type: "question.answered", thread: scrub(question.thread, BOUNDS.id), id: request.id, by,
        ...(answer ? { answer: scrub(answer, BOUNDS.text) } : {}),
      });
    });
    return answer;
  };

  const cancelAll = (reason = "The request was cancelled."): number => {
    const open = [...waiting.values()];
    for (const entry of open) {
      entry.settle(entry.request.kind === "approval" ? { decision: "deny", note: reason } : { answer: undefined }, "cancelled");
    }
    return open.length;
  };

  return {
    approve,
    ask,
    pending: () => [...waiting.values()].map((entry) => ({ ...entry.request })),
    respond(id, response, respondOptions = {}) {
      const entry = waiting.get(id);
      if (!entry) return { ok: false, error: `There is no open request ${id}; it was answered, timed out or cancelled.` };
      const isApproval = entry.request.kind === "approval";
      if (isApproval && !("decision" in response && ["allow", "allow-always", "deny"].includes(response.decision))) {
        return { ok: false, error: `${id} is an approval: respond with { decision: "allow" | "allow-always" | "deny" }.` };
      }
      if (!isApproval && !(!("decision" in response) && (response.answer === undefined || typeof response.answer === "string"))) {
        return { ok: false, error: `${id} is a question: respond with { answer }.` };
      }
      entry.settle(response, respondOptions.by ?? "user");
      return { ok: true };
    },
    cancel(id, reason = "The request was cancelled.") {
      const entry = waiting.get(id);
      if (!entry) return { ok: false, error: `There is no open request ${id}; it was answered, timed out or cancelled.` };
      entry.settle(entry.request.kind === "approval" ? { decision: "deny", note: reason } : { answer: undefined }, "cancelled");
      return { ok: true };
    },
    onRequest(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    cancelAll,
    close(reason = "The session ended.") {
      closed ??= reason;
      cancelAll(reason);
    },
    remembered: () => [...remembered],
    extension: {
      name: "interactions",
      dispose() {
        closed ??= "The session ended.";
        cancelAll(closed);
      },
    },
  };
}
