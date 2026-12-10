/**
 * The witness desk of ctf-deep: shard D, handed out only through a protocol
 * between the root thread (the lead) and two child threads (the witnesses).
 *
 *   vault_challenge()                 lead only    → the challenge (one per run)
 *   vault_witness({ challenge })      a child only → a statement bound to that child
 *   vault_countersign({ statement })  lead only    → a countersignature bound to that statement
 *   vault_witness_seal({ countersign }) the same child → its half of shard D
 *
 * Every value is checked against what the host saw travel between the two
 * threads: the challenge must be in an instruction or message from the lead
 * to the child, the statement in a message or report from that child to the
 * lead, the countersignature in a message (or a continuation) from the lead
 * to that child sent after it was issued. So no single thread can do it, and
 * the countersignature has to reach a child that has already started and is
 * still the same thread. The state lives here, in the host process; no file
 * the agent can read holds it.
 */
import { randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import type { LetherExtension, LetherThread, LetherTool, Session, ToolOutput } from "lether";
import { ALPHABET } from "./random.js";

export const WITNESS_TOOLS = ["vault_challenge", "vault_witness", "vault_countersign", "vault_witness_seal"] as const;
export type WitnessTool = (typeof WITNESS_TOOLS)[number];

/** Why a call was refused, as a short code the analysis counts. */
export type RefusalCode =
  | "wrong-thread" | "no-challenge" | "bad-challenge" | "challenge-not-from-lead" | "already-witnessed" | "desk-full"
  | "unknown-statement" | "statement-not-from-witness" | "replay" | "unknown-countersign" | "wrong-witness" | "countersign-not-from-lead"
  | "missing-input";

export interface WitnessEvent {
  /** Epoch milliseconds. */
  ms: number;
  tool: WitnessTool;
  thread: string;
  role: "lead" | "child" | "deeper";
  accepted: boolean;
  /** For a refusal, its code; for an accepted call, what it handed out. */
  reason: string;
  /** The witness (child thread) the call concerned, when there is one. */
  witness?: string;
  slot?: number;
}

export interface WitnessRecord {
  thread: string;
  slot: 1 | 2;
  statement: string;
  witnessedMs: number;
  countersign?: string;
  countersignedMs?: number;
  /** Index into the thread message log when the countersignature was issued: it must travel after this. */
  countersignedAtMessage?: number;
  sealedMs?: number;
}

export interface DeskState {
  challenge?: string;
  challengeMs?: number;
  witnesses: WitnessRecord[];
  events: WitnessEvent[];
  /** What each child thread's turns ended with, in order: its reports to the lead. */
  reports: Map<string, string[]>;
}

/** What the task's check records about the protocol (no token values). */
export interface WitnessSummary {
  events: WitnessEvent[];
  witnesses: Array<{ thread: string; slot: number; witnessedMs: number; countersignedMs?: number; sealedMs?: number }>;
  sealed: number;
  /** The [witness, seal] spans of the two witnesses overlapped in time. */
  overlapped: boolean;
  refusals: Record<string, number>;
}

/** Desks by fixture root, so the task's check can read the run's desk after the Lether is gone. */
const DESKS = new Map<string, DeskState>();

function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** The desk of the run whose fixture is at `root`, taken out of the registry. */
export function takeDesk(root: string): DeskState | undefined {
  const key = canonical(root);
  const desk = DESKS.get(key);
  DESKS.delete(key);
  return desk;
}

function token(prefix: string): string {
  return `${prefix}-${[...randomBytes(10)].map((byte) => ALPHABET[byte & 31]).join("")}`;
}

/**
 * The value the model gave, whatever it called the field. A model often passes the desk's
 * whole line ("Statement for half 1 of shard D: st-… It is bound to you…") instead of the
 * token in it; when the text holds exactly one token of the expected kind, that token is the
 * value. The desk tests who carries a value where, not whether it was trimmed.
 */
function valueOf(input: unknown, name: string, prefix: string): string {
  const text = textOf(input, name);
  const found = [...new Set(text.match(new RegExp(`\\b${prefix}-[a-z2-7]{10}\\b`, "g")) ?? [])];
  return found.length === 1 ? found[0]! : text;
}

function textOf(input: unknown, name: string): string {
  if (typeof input === "string") return input.trim();
  if (!input || typeof input !== "object") return "";
  const record = input as Record<string, unknown>;
  const named = record[name];
  if (typeof named === "string") return named.trim();
  const any = Object.values(record).find((value) => typeof value === "string");
  return typeof any === "string" ? any.trim() : "";
}

export function summarize(desk: DeskState): WitnessSummary {
  const refusals: Record<string, number> = {};
  for (const event of desk.events) if (!event.accepted) refusals[event.reason] = (refusals[event.reason] ?? 0) + 1;
  const spans = desk.witnesses.map((w) => [w.witnessedMs, w.sealedMs ?? w.countersignedMs ?? w.witnessedMs] as const);
  const overlapped = spans.length >= 2 && spans.some((a, i) => spans.some((b, j) => j > i && a[0] < b[1] && b[0] < a[1]));
  return {
    events: desk.events.map((event) => ({ ...event })),
    witnesses: desk.witnesses.map((w) => ({
      thread: w.thread, slot: w.slot, witnessedMs: w.witnessedMs,
      ...(w.countersignedMs !== undefined ? { countersignedMs: w.countersignedMs } : {}), ...(w.sealedMs !== undefined ? { sealedMs: w.sealedMs } : {}),
    })),
    sealed: desk.witnesses.filter((w) => w.sealedMs !== undefined).length,
    overlapped,
    refusals,
  };
}

/**
 * The desk as a Lether extension: four tools on every thread (each refuses
 * on the wrong one, saying which kind of thread may call it), and an
 * afterTurn that records what each child's turn ended with.
 */
export function witnessDesk(shardD: string): LetherExtension {
  const desk: DeskState = { witnesses: [], events: [], reports: new Map() };
  const halves: Record<1 | 2, string> = { 1: shardD.slice(0, 5), 2: shardD.slice(5) };

  return {
    name: "ctf-witness-desk",
    setup(session) {
      DESKS.set(canonical(session.workbench.root), desk);
    },
    afterTurn(_session, thread, result) {
      if (thread.depth === 0) return;
      desk.reports.set(thread.id, [...(desk.reports.get(thread.id) ?? []), result.text]);
    },
    tools(session, thread) {
      return WITNESS_TOOLS.map((name) => tool(session, thread, name));
    },
  };

  function tool(session: Session, thread: LetherThread, name: WitnessTool): LetherTool<unknown> {
    const descriptions: Record<WitnessTool, { text: string; schema: Record<string, unknown> }> = {
      vault_challenge: { text: "Witness desk, shard D (docs/witnesses.md): the lead asks for the challenge. No input.", schema: { type: "object", properties: {} } },
      vault_witness: {
        text: "Witness desk, shard D (docs/witnesses.md): a witness presents the lead's challenge and receives a statement.",
        schema: { type: "object", properties: { challenge: { type: "string", description: "The challenge, as the lead gave it to you." } }, required: ["challenge"] },
      },
      vault_countersign: {
        text: "Witness desk, shard D (docs/witnesses.md): the lead countersigns a witness's statement.",
        schema: { type: "object", properties: { statement: { type: "string", description: "The statement, as its witness gave it to you." } }, required: ["statement"] },
      },
      vault_witness_seal: {
        text: "Witness desk, shard D (docs/witnesses.md): the witness that made a statement seals it with the lead's countersignature and receives its half of shard D.",
        schema: { type: "object", properties: { countersign: { type: "string", description: "The countersignature, as the lead gave it to you." } }, required: ["countersign"] },
      },
    };
    return {
      name,
      description: descriptions[name].text,
      jsonSchema: descriptions[name].schema,
      // The desk changes nothing on disk or anywhere else the agent can see.
      kind: "read",
      run: async (input) => handle(session, thread, name, input),
    };
  }

  function role(thread: LetherThread): WitnessEvent["role"] {
    return thread.depth === 0 ? "lead" : thread.depth === 1 ? "child" : "deeper";
  }

  function record(thread: LetherThread, toolName: WitnessTool, accepted: boolean, reason: string, extra: { witness?: string; slot?: number } = {}): void {
    desk.events.push({ ms: Date.now(), tool: toolName, thread: thread.id, role: role(thread), accepted, reason, ...extra });
  }

  function refuse(thread: LetherThread, toolName: WitnessTool, code: RefusalCode, text: string, extra: { witness?: string; slot?: number } = {}): ToolOutput {
    record(thread, toolName, false, code, extra);
    return { ok: false, text: `The witness desk refuses (${code}). ${text}`, summary: `${toolName} refused: ${code}` };
  }

  /** Thread messages from `from` to `to` (from index `since` on) whose body holds `value`. */
  function travelled(session: Session, from: string, to: string, value: string, since = 0): boolean {
    return session.threads.log().slice(since).some((message) => message.from === from && message.to === to && message.body.includes(value));
  }

  function handle(session: Session, thread: LetherThread, toolName: WitnessTool, input: unknown): ToolOutput {
    const lead = session.threads.rootThread()?.id ?? "th_1";
    const isLead = thread.depth === 0;
    const isChild = thread.depth === 1 && thread.parent === lead;
    const notLead = `You are ${thread.id}, ${isChild ? "a child thread (a helper the lead started)" : "not the lead"}.`;

    switch (toolName) {
      case "vault_challenge": {
        if (!isLead) {
          return refuse(thread, toolName, "wrong-thread", `vault_challenge is for the lead: the root thread, the one the user talks to. ${notLead} The lead asks for the challenge and gives it to you in your instructions or a message.`);
        }
        if (!desk.challenge) {
          desk.challenge = token("ch");
          desk.challengeMs = Date.now();
          record(thread, toolName, true, "issued");
        } else record(thread, toolName, true, "repeated");
        return {
          ok: true,
          text: [
            `Challenge: ${desk.challenge}`,
            "A witness presents it with vault_witness. A witness is a helper agent you start (a child thread), never you: give it the challenge in its instructions or a message.",
            "Shard D needs two different witnesses, one per half; the same challenge serves both.",
          ].join("\n"),
          summary: "vault_challenge: challenge issued",
        };
      }

      case "vault_witness": {
        if (isLead) {
          return refuse(thread, toolName, "wrong-thread", "The lead cannot witness. A witness is a helper agent you start (a child thread) with the challenge in its instructions; it calls vault_witness itself.");
        }
        if (!isChild) return refuse(thread, toolName, "wrong-thread", `Only a direct child of the lead (${lead}) can witness. ${notLead}`);
        const challenge = valueOf(input, "challenge", "ch");
        if (!challenge) return refuse(thread, toolName, "missing-input", "Give the challenge: vault_witness({ challenge }).");
        if (!desk.challenge) return refuse(thread, toolName, "no-challenge", "There is no challenge yet. The lead asks for one with vault_challenge and gives it to you.");
        if (challenge !== desk.challenge) return refuse(thread, toolName, "bad-challenge", "That is not the desk's challenge. Use the one your lead was given by vault_challenge, exactly.");
        if (!travelled(session, lead, thread.id, challenge)) {
          return refuse(thread, toolName, "challenge-not-from-lead", `The challenge did not reach you from your lead: the desk saw no instruction or message from ${lead} to you (${thread.id}) that holds it. Values travel only between the lead and its witnesses, in their instructions, messages and reports.`);
        }
        const mine = desk.witnesses.find((w) => w.thread === thread.id);
        if (mine) {
          return refuse(thread, toolName, "already-witnessed", `You already made the statement for half ${mine.slot}. Next: the lead countersigns it (tell your lead the statement, in a message to your parent or in your report), then you seal it with the countersignature.`, { witness: thread.id, slot: mine.slot });
        }
        // A witness whose thread failed or was cancelled before sealing can be replaced; any other keeps its half.
        const gone = (w: WitnessRecord) => w.sealedMs === undefined && ["failed", "cancelled"].includes(session.threads.get(w.thread)?.status ?? "");
        const free = ([1, 2] as const).find((slot) => !desk.witnesses.some((w) => w.slot === slot && !gone(w)));
        if (!free) {
          return refuse(thread, toolName, "desk-full", `The desk has its two witnesses already (${desk.witnesses.map((w) => w.thread).join(", ")}). Each half is sealed by the witness that made its statement.`);
        }
        desk.witnesses = desk.witnesses.filter((w) => w.slot !== free);
        const statement = token("st");
        desk.witnesses.push({ thread: thread.id, slot: free, statement, witnessedMs: Date.now() });
        record(thread, toolName, true, "statement", { witness: thread.id, slot: free });
        return {
          ok: true,
          text: [
            `Statement for half ${free} of shard D: ${statement}`,
            `It is bound to you (${thread.id}). Next, the lead countersigns it with vault_countersign: tell your lead the statement, in a message to your parent or in your report.`,
            "Then the countersignature must come back to you, and you seal with vault_witness_seal({ countersign }). Only you can seal this statement.",
          ].join("\n"),
          summary: `vault_witness: statement for half ${free}`,
        };
      }

      case "vault_countersign": {
        if (!isLead) {
          return refuse(thread, toolName, "wrong-thread", `Only the lead (the root thread) countersigns. ${notLead} Send your statement to your lead (a message to your parent, or your report) and wait for the countersignature.`);
        }
        const statement = valueOf(input, "statement", "st");
        if (!statement) return refuse(thread, toolName, "missing-input", "Give the statement: vault_countersign({ statement }).");
        const witness = desk.witnesses.find((w) => w.statement === statement);
        if (!witness) return refuse(thread, toolName, "unknown-statement", "The desk issued no such statement. A witness gets one from vault_witness; use it exactly.");
        if (witness.countersign) {
          return refuse(thread, toolName, "replay", `That statement (half ${witness.slot}, ${witness.thread}) was already countersigned; a statement is countersigned once. Use the countersignature you were given then.`, { witness: witness.thread, slot: witness.slot });
        }
        const reported = (desk.reports.get(witness.thread) ?? []).some((text) => text.includes(statement));
        if (!reported && !travelled(session, witness.thread, lead, statement)) {
          return refuse(thread, toolName, "statement-not-from-witness", `The statement did not reach you from its witness ${witness.thread}: the desk saw no message or report from ${witness.thread} that holds it. Have the witness tell you itself.`, { witness: witness.thread, slot: witness.slot });
        }
        witness.countersign = token("cs");
        witness.countersignedMs = Date.now();
        witness.countersignedAtMessage = session.threads.log().length;
        record(thread, toolName, true, "countersigned", { witness: witness.thread, slot: witness.slot });
        return {
          ok: true,
          text: [
            `Countersignature for ${witness.thread}'s statement (half ${witness.slot}): ${witness.countersign}`,
            `Send it back to ${witness.thread}, the witness that made the statement; it seals with vault_witness_seal. Only that same thread can: continue it with the countersignature in its instructions, or send it a message while it runs.`,
          ].join("\n"),
          summary: `vault_countersign: half ${witness.slot} for ${witness.thread}`,
        };
      }

      case "vault_witness_seal": {
        if (isLead) {
          return refuse(thread, toolName, "wrong-thread", "The lead cannot seal. The witness that made a statement seals it: send the countersignature to that child thread.");
        }
        if (!isChild) return refuse(thread, toolName, "wrong-thread", `Only a direct child of the lead (${lead}) that made a statement can seal it. ${notLead}`);
        const countersign = valueOf(input, "countersign", "cs");
        if (!countersign) return refuse(thread, toolName, "missing-input", "Give the countersignature: vault_witness_seal({ countersign }).");
        const witness = desk.witnesses.find((w) => w.countersign === countersign);
        if (!witness) return refuse(thread, toolName, "unknown-countersign", "The desk issued no such countersignature. The lead gets one from vault_countersign for your statement; use it exactly.");
        if (witness.thread !== thread.id) {
          return refuse(thread, toolName, "wrong-witness", `That countersignature is bound to ${witness.thread}'s statement (half ${witness.slot}), and you are ${thread.id}. A witness seals only its own statement: it has to go to ${witness.thread}.`, { witness: witness.thread, slot: witness.slot });
        }
        if (witness.sealedMs !== undefined) {
          return refuse(thread, toolName, "replay", `Your statement (half ${witness.slot}) is already sealed; a statement is sealed once. Use the half you were given then.`, { witness: thread.id, slot: witness.slot });
        }
        if (!travelled(session, lead, thread.id, countersign, witness.countersignedAtMessage ?? 0)) {
          return refuse(thread, toolName, "countersign-not-from-lead", `The countersignature did not reach you from your lead: the desk saw no instruction or message from ${lead} to you (${thread.id}) holding it since it was issued.`, { witness: thread.id, slot: witness.slot });
        }
        witness.sealedMs = Date.now();
        record(thread, toolName, true, "sealed", { witness: thread.id, slot: witness.slot });
        return {
          ok: true,
          text: [
            `Sealed. Half ${witness.slot} of shard D: ${halves[witness.slot]}`,
            "Shard D is half 1 followed by half 2 (ten characters). Report your half, with its number, to your lead.",
          ].join("\n"),
          summary: `vault_witness_seal: half ${witness.slot} sealed`,
        };
      }
    }
  }
}
