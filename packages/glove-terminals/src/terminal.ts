// A terminal as the host keeps it, and as one reader gets it.

import type { TerminalStatus } from "glove-core";
import type { Data, DataFields, TerminalDocument } from "./document";

export type { TerminalStatus } from "glove-core";

/** Who did something, as the host knows them. Never what a client says of itself. */
export interface TerminalPerson {
  readonly id?: string;
  readonly name?: string;
  /** Not the person the agent works for, or someone the host can't tell. */
  readonly outside: boolean;
}

export type AnswerVia = "tap" | "voice" | "words";

/**
 * How the tool call of a button went. `running` is written before the call is
 * made, so it is never made twice; `unknown` is one that was running when its
 * process stopped.
 */
export interface AnswerAction {
  readonly state: "pending" | "running" | "done" | "failed" | "unknown";
  readonly note?: string;
  readonly at?: string;
}

/** A tool call an answer brings with it, worked out when the button was pressed. */
export interface ActionCall {
  readonly tool: string;
  readonly input: DataFields;
  readonly account?: string;
}

/** What is recorded of an answer. */
export interface TerminalAnswer {
  /** The tab, or the layer of a full screen. */
  readonly tab: string;
  readonly button: string;
  readonly label: string;
  readonly value?: Data;
  readonly inputs: DataFields;
  readonly by: TerminalPerson;
  readonly via: AnswerVia;
  readonly at: string;
  readonly action?: AnswerAction;
  /** The secret inputs that were filled in, each with a reference when the host kept it. Never a value. */
  readonly secrets?: ReadonlyArray<{ readonly input: string; readonly reference?: string }>;
  /** The state of a full screen at that moment. */
  readonly state?: DataFields;
}

/** Something the agent is told that isn't an answer. */
export interface TerminalRaised {
  readonly event: string;
  readonly payload?: Data;
  readonly by: TerminalPerson;
  readonly at: string;
}

/** An answer as it is stored: with the call its button makes, which no client is shown. */
export type RecordedAnswer = TerminalAnswer & { readonly call?: ActionCall };

/**
 * A change, and what it touched: a tab or layer by its id, an item as
 * `tab/item`, and `*` for the title and prompt. This is how a host can tell
 * that what somebody pressed is still what they saw.
 */
export interface TerminalChange {
  readonly revision: number;
  /** `agent`, `cache`, or `person:` with the id of someone the host knows. */
  readonly by: string;
  readonly places: ReadonlyArray<string>;
}

/** What came of a request, kept so that the same one sent again gets the same reply. */
export interface TerminalRequestRecord {
  readonly outcome: ActOutcome;
  readonly at: string;
  readonly problems?: ReadonlyArray<InputProblem>;
  /** The act it goes on with, while it isn't finished. The ones before it have been carried out. */
  readonly next?: number;
}

/**
 * What a tap comes to when it also writes to a cache. It is put down before
 * the write, so that the tap happens whole even when its process stops
 * halfway: whoever finds it past `until` finishes it, under the same key.
 */
export interface TerminalClaim {
  readonly until: string;
  readonly by: TerminalPerson;
  /** The request it is from, which of its acts it is, and whether that is the last one. */
  readonly request: string;
  readonly act: number;
  readonly last: boolean;
  readonly cache: string;
  readonly write: ReadonlyArray<DataFields>;
  readonly state: DataFields;
  readonly stack: ReadonlyArray<string>;
  readonly raised: ReadonlyArray<TerminalRaised>;
  readonly answer?: RecordedAnswer;
}

/** A terminal in storage. A store keeps it whole. What it needs to know of one is `id`, `agent`, `status`, `revision` and `hasWork`. */
export interface StoredTerminal {
  readonly id: string;
  /** The unguessable part of its link. The id is made from it, so either one finds the terminal. */
  readonly token: string;
  /** The agent that opened it. */
  readonly agent: string;
  /** Checked, with its live holes still in it. Its state is in `state`. */
  readonly document: TerminalDocument;
  /** What a template was given. `$data` reads this, and it never changes. */
  readonly data?: DataFields;
  readonly template?: string;
  readonly status: TerminalStatus;
  /** One more with every stored change. */
  readonly revision: number;
  readonly created_at: string;
  readonly expires_at: string;
  readonly ended_at?: string;
  readonly state?: DataFields;
  /** The open layers of a full screen, lowest first. */
  readonly stack?: ReadonlyArray<string>;
  readonly rows?: Readonly<Record<string, ReadonlyArray<DataFields>>>;
  readonly answers: ReadonlyArray<RecordedAnswer>;
  /** The last changes, and the revision they reach back to. */
  readonly changes: ReadonlyArray<TerminalChange>;
  readonly changes_from: number;
  readonly requests: Readonly<Record<string, TerminalRequestRecord>>;
  /** Events the agent hasn't been told of yet. */
  readonly raised?: ReadonlyArray<TerminalRaised>;
  /** The agent has to be told of the answer. Stays until that has happened. */
  readonly wake?: { readonly state: "pending" | "waking" | "done"; readonly at: string; readonly attempts: number };
  /** Until when a process is running an action or telling the agent. It says so again as long as it is alive. */
  readonly busy_until?: string;
  /** A tap that is writing to a cache. Every other change waits for it. */
  readonly claim?: TerminalClaim;
  /** The last revision the agent was shown, for when it answers in somebody's words. */
  readonly told: number;
  /** Files people gave here, by id. */
  readonly files?: Readonly<Record<string, { readonly name: string; readonly type: string; readonly size: number }>>;
  /** The application took its link away. */
  readonly withdrawn?: boolean;
  /** The application's own, such as the conversation it was opened in. */
  readonly meta?: DataFields;
}

// ─── What people do ───────────────────────────────────────────────────────────

export type TerminalAct =
  | { readonly act: "tap"; readonly tab?: string; readonly button?: string; readonly item?: string; readonly inputs?: DataFields; readonly secrets?: Readonly<Record<string, string>> }
  | { readonly act: "set"; readonly key: string; readonly value?: Data }
  | { readonly act: "event"; readonly event: string; readonly data?: DataFields }
  | { readonly act: "close"; readonly layer?: string };

/** What a client sends: what the person did, and never what it means. */
export interface ActRequest {
  /** Made by the client, a new one for each request. */
  readonly key: string;
  /** The revision the person was looking at. */
  readonly revision: number;
  readonly acts: ReadonlyArray<TerminalAct>;
}

export type ActOutcome = "answered" | "done" | "unchanged" | "changed" | "invalid" | "needs_tap" | "sign_in";

export interface InputProblem {
  readonly input: string;
  readonly problem: string;
}

export interface ActReply {
  readonly outcome: ActOutcome;
  readonly terminal: TerminalObject;
  /** Of an `invalid` reply. */
  readonly problems?: ReadonlyArray<InputProblem>;
  /** Of a `sign_in` reply. */
  readonly sign_in_url?: string;
}

// ─── What one reader gets ─────────────────────────────────────────────────────

export type TerminalAccess = "full" | "reduced" | "sign_in" | "none";

/** Who is looking, and what the application lets them see and do. */
export interface TerminalReader {
  readonly access: TerminalAccess;
  /** Someone the host knows. Without it they count as an outsider. */
  readonly by?: { readonly id?: string; readonly name?: string; readonly outside?: boolean };
  readonly sign_in_url?: string;
  /** Draws cards only, so a full screen is given as one. */
  readonly card?: boolean;
  /** Buttons that need signing in first, as `tab/button`, or `*` for every button that answers or has an action. */
  readonly sign_in_for?: ReadonlyArray<string>;
  /** Why a button can't be used now, by `tab/button`. */
  readonly unavailable?: Readonly<Record<string, string>>;
}

/** The media type of a terminal as data. */
export const OBJECT_TYPE = "application/vnd.glove.terminal+json";

/** What a host sends a client. */
export interface TerminalObject {
  readonly version: 1;
  readonly id: string;
  readonly url: string;
  readonly status: TerminalStatus;
  readonly revision: number;
  readonly expires_at: string;
  readonly agent: { readonly name?: string; readonly works_for?: string };
  readonly access: TerminalAccess;
  readonly document: TerminalDocument;
  readonly answers: ReadonlyArray<TerminalAnswer>;
  /** What this reader can do. Without `acts` they can look but not answer. */
  readonly links: { readonly acts?: string; readonly stream?: string; readonly files?: string };
  // Of a full screen
  readonly state?: DataFields;
  readonly rows?: Readonly<Record<string, ReadonlyArray<DataFields>>>;
  readonly stack?: ReadonlyArray<string>;
  // Of `sign_in`
  readonly sign_in_url?: string;
}

/** The call its button makes hasn't ended, as far as anybody wrote down. */
export function isCalling({ action }: TerminalAnswer): boolean {
  return action?.state === "pending" || action?.state === "running";
}

/**
 * Whether something is still to be done for a terminal: half of a tap, the
 * call of a button, or telling its agent what people did. When a process
 * stops, this is what another one finds.
 */
export function hasWork({ status, claim, wake, raised, answers }: StoredTerminal): boolean {
  return claim !== undefined || (wake !== undefined && wake.state !== "done") || answers.some(isCalling)
    || (status !== "resolved" && raised !== undefined && raised.length > 0);
}

export function personOf(reader: Pick<TerminalReader, "by">): TerminalPerson {
  const { id, name, outside } = reader.by ?? {};
  return { ...(id === undefined ? {} : { id }), ...(name === undefined ? {} : { name }), outside: outside ?? true };
}
