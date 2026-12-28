// Carrying out what people do on a terminal, and keeping what came of it.

import { workOut, type Refused, type Step } from "./act";
import type { TerminalsConfig } from "./host";
import type { KeptTerminals } from "./kept";
import type { Effects } from "./operations";
import { keysOfRows, readRows, sameRows, type Rows } from "./rows";
import {
  personOf, type ActOutcome, type ActRequest, type AnswerVia, type InputProblem, type StoredTerminal, type TerminalClaim,
  type TerminalPerson, type TerminalRaised, type TerminalReader, type TerminalRequestRecord,
} from "./terminal";

/** How long a tap may take to write to a cache before somebody else finishes it. */
const CLAIM_MS = 30_000;
/** Requests whose keys one terminal remembers. */
const MOST_REQUESTS = 5_000;

export interface Acted {
  readonly terminal: StoredTerminal;
  readonly outcome: ActOutcome;
  readonly problems?: ReadonlyArray<InputProblem>;
}

/** Which act of which request it is. */
type Place = Pick<TerminalClaim, "request" | "act" | "last">;
/** What an act leaves behind. */
type Left = Pick<TerminalClaim, "state" | "stack" | "raised" | "answer">;

export class Acting {
  constructor(
    private readonly kept: KeptTerminals,
    private readonly config: TerminalsConfig,
    private readonly now: () => Date,
  ) {}

  /**
   * Carry a request out, act by act. Each act is worked out from the terminal
   * as it is stored and counts only if nobody changed it meanwhile. What came
   * of it is stored in the same step, under the request's key, so the same
   * request sent again finds the reply instead of happening again.
   */
  async act(id: string, request: ActRequest, reader: TerminalReader, via: AnswerVia): Promise<Acted | undefined> {
    const by = personOf(reader);
    const mine = new Set<number>();
    const references: Array<Record<string, string> | undefined> = [];
    for (;;) {
      const terminal = await this.kept.free(id);
      if (!terminal) return undefined;
      const known = Object.hasOwn(terminal.requests, request.key) ? terminal.requests[request.key] : undefined;
      const index = known ? known.next : 0;
      const act = index === undefined ? undefined : request.acts[index];
      if (index === undefined || !act) return { terminal, outcome: known?.outcome ?? "done", ...(known?.problems ? { problems: known.problems } : {}) };
      if (terminal.status !== "open") return { terminal, outcome: known?.outcome === "answered" ? "answered" : "unchanged" };

      const context = { reader, by, via, now: this.now(), revision: request.revision, mine, knownFile: (file: string) => Object.hasOwn(terminal.files ?? {}, file) };
      let step = barred(reader) ?? workOut(terminal, act, context);
      if (step.ok && step.secrets.length) {
        const kept = references[index] ??= await this.keepSecrets(terminal, `${request.key}:${index}`, step.secrets, by);
        step = workOut(terminal, act, { ...context, references: kept });
      }
      const place = { request: request.key, act: index, last: index === request.acts.length - 1 };
      const after = !step.ok ? await this.refuse(terminal, step, place)
        : step.writes.length ? await this.write(terminal, step, place, by)
        : await this.leave(terminal, { ...step, raised: this.raised(step, by) }, place, by);
      if (after) mine.add(after.revision);
    }
  }

  /**
   * Finish the tap a terminal is claimed for: make its write, and then keep
   * the rest of it. The write has a key of its own, so it happens once however
   * often this is tried.
   */
  async finish(terminal: StoredTerminal): Promise<StoredTerminal | undefined> {
    const claim = terminal.claim!;
    const { caches } = this.config;
    if (!caches) throw new Error(`Terminal "${terminal.id}" is in the middle of writing to the cache "${claim.cache}", and there are no caches here to finish it.`);
    const tap = `tap:${terminal.id}:${claim.request}`;
    const reply = await caches
      .write({ cache: claim.cache, key: `${tap}:${claim.act}`, write: claim.write }, { cause: { kind: "tap", terminal: terminal.id, ...(claim.by.outside ? { outside: true as const } : {}) }, chain: [tap] })
      .catch(async (error: unknown) => {
        // It may have been written all the same. Whoever comes next tries again at once.
        await this.kept.put(terminal, { claim: { ...claim, until: this.now().toISOString() } }).catch(() => undefined);
        throw error;
      });
    if (reply.ok) return this.leave(terminal, claim, claim, claim.by, true);
    return this.refuse(terminal, reply.reason === "condition"
      ? { ok: false, outcome: "changed" }
      : { ok: false, outcome: "invalid", problems: reply.problems.map(({ problem }) => ({ input: "", problem })) }, claim);
  }

  /** Put down what a tap comes to, and then make its write. */
  private async write(terminal: StoredTerminal, step: Step, place: Place, by: TerminalPerson): Promise<StoredTerminal | undefined> {
    const claimed = await this.kept.put(terminal, {
      claim: {
        ...place, by,
        until: new Date(this.now().getTime() + CLAIM_MS).toISOString(),
        // A tap writes to one cache, so all of its writes happen together or not at all.
        cache: step.writes[0]!.cache,
        write: step.writes.flatMap((one) => one.write),
        state: step.state, stack: step.stack, raised: this.raised(step, by),
        ...(step.answer ? { answer: step.answer } : {}),
      },
    });
    return claimed && this.finish(claimed);
  }

  private async leave(terminal: StoredTerminal, left: Left, place: Place, by: TerminalPerson, wrote = false): Promise<StoredTerminal | undefined> {
    const { answer, raised } = left;
    const state = terminal.state || Object.keys(left.state).length ? left.state : undefined;
    const live = { document: terminal.document, ...(state ? { state } : {}), ...(terminal.data ? { data: terminal.data } : {}) };
    const rows = await this.rowsAfter(terminal, live, wrote);
    const names = new Set(raised.map((one) => one.event));
    return this.kept.put(terminal, {
      claim: undefined,
      ...(state ? { state } : {}),
      ...(terminal.document.layers ? { stack: left.stack } : {}),
      ...(rows ? { rows } : {}),
      ...(raised.length ? { raised: [...(terminal.raised ?? []).filter((one) => !names.has(one.event)), ...raised] } : {}),
      ...(answer ? { answers: [...terminal.answers, answer] } : {}),
      requests: this.requests(terminal, place, answer ? "answered" : "done"),
    }, `person:${by.id ?? ""}`);
  }

  private refuse(terminal: StoredTerminal, refused: Refused, place: Place): Promise<StoredTerminal | undefined> {
    return this.kept.put(terminal, { claim: undefined, requests: this.requests(terminal, place, refused.outcome, refused.problems) });
  }

  /** The reply so far. One act that answered makes it `answered`, whatever became of the ones after it. */
  private requests(terminal: StoredTerminal, place: Place, outcome: ActOutcome, problems?: ReadonlyArray<InputProblem>): StoredTerminal["requests"] {
    const answered = outcome === "answered" || terminal.requests[place.request]?.outcome === "answered";
    const carriedOut = outcome === "answered" || outcome === "done";
    const record: TerminalRequestRecord = {
      outcome: answered ? "answered" : outcome,
      at: this.now().toISOString(),
      ...(problems && !answered ? { problems } : {}),
      ...(carriedOut && !place.last ? { next: place.act + 1 } : {}),
    };
    const { [place.request]: _before, ...others } = terminal.requests;
    const names = Object.keys(others);
    if (names.length >= MOST_REQUESTS) {
      const oldest = names.reduce((first, name) => others[name]!.at < others[first]!.at ? name : first);
      delete (others as Record<string, TerminalRequestRecord>)[oldest];
    }
    return { ...others, [place.request]: record };
  }

  /** What the agent will be told, with only the latest of each name. */
  private raised(step: Effects, by: TerminalPerson): TerminalRaised[] {
    const at = this.now().toISOString();
    return [...new Map(step.events.map((one) => [one.event, { ...one, by, at }])).values()];
  }

  /** The records a terminal shows once it has this state. */
  private async rowsAfter(terminal: StoredTerminal, live: Pick<StoredTerminal, "document" | "state" | "data">, wrote: boolean): Promise<Rows | undefined> {
    const { caches } = this.config;
    if (!caches || !terminal.document.rows) return undefined;
    const chosen = [...keysOfRows(terminal.document)].some((key) => terminal.state?.[key] !== live.state?.[key]);
    if (!wrote && !chosen) return undefined;
    const failed = (error: unknown): undefined => { this.config.failed?.(error, `reading the records of the terminal ${terminal.id}`); };
    // The cache tells of the change as well, so records that can't be read now are read then.
    const rows = await readRows({ ...live, ...(chosen ? {} : { rows: terminal.rows }) }, caches, failed).catch(failed);
    return rows && sameRows(terminal.rows, rows);
  }

  private async keepSecrets(terminal: StoredTerminal, key: string, secrets: Step["secrets"], by: TerminalPerson): Promise<Record<string, string>> {
    const references: Record<string, string> = {};
    for (const { input, value } of secrets) {
      const reference = await this.config.keepSecret?.(value, { terminal, input, by, key: `${terminal.id}:${key}:${input}` });
      if (reference !== undefined) references[input] = reference;
    }
    return references;
  }
}

/** Why somebody can't act here at all. */
function barred(reader: TerminalReader): Refused | undefined {
  if (reader.access === "full") return undefined;
  return { ok: false, outcome: reader.access === "sign_in" ? "sign_in" : "unchanged" };
}
