import type { ModelPromptResult, NotifySubscribersFunction, PromptRequest } from "glove-core";
import { createLether, type Lether, type LetherOptions } from "../src/index.js";
import { createInteractions, decodeEvent, encodeEvent, eventsExtension, type EventsHandle, type EventsOptions, type Interactions, type InteractionsOptions, type LetherEvent } from "../src/events/index.js";
import { BUGGY_PROJECT, ScriptedModel, tempProject, tempState, type Step } from "./helpers.js";

/**
 * A ScriptedModel that streams the way a real adapter does: the reply text in
 * small `text_delta` chunks, a `tool_use` per call, then
 * `model_response_complete`.
 */
export class StreamingModel extends ScriptedModel {
  constructor(scripts: Record<string, Step[]>, private readonly chunk = 5) {
    super(scripts, "streaming");
  }

  override async prompt(request: PromptRequest, notify?: NotifySubscribersFunction): Promise<ModelPromptResult> {
    const result = await super.prompt(request);
    const message = result.messages[0]!;
    if (notify) {
      const text = message.text ?? "";
      for (let at = 0; at < text.length; at += this.chunk) await notify("text_delta", { text: text.slice(at, at + this.chunk) });
      for (const call of message.tool_calls ?? []) await notify("tool_use", { id: call.id!, name: call.tool_name, input: call.input_args });
      await notify("model_response_complete", {
        text, ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}), stop_reason: message.tool_calls?.length ? "tool_use" : "end_turn",
        tokens_in: result.tokens_in, tokens_out: result.tokens_out,
      });
    }
    return result;
  }
}

export const FIXED_PROJECT: Record<string, string> = {
  ...BUGGY_PROJECT,
  "src/sum.js": "export function sum(a, b) {\n  return a + b;\n}\n",
  "notes.txt": "one\ntwo\nthree\nfour\n",
};

export interface Rig {
  agent: Lether;
  events: EventsHandle;
  interactions: Interactions;
  /** Every event, as the `on` listener saw it. */
  seen: LetherEvent[];
  root: string;
}

export function rig(
  model: LetherOptions["model"],
  options: {
    files?: Record<string, string>;
    lether?: Partial<LetherOptions>;
    events?: EventsOptions;
    interactions?: Omit<InteractionsOptions, "events">;
    /** Leave approve and ask out: nobody is present. */
    headless?: boolean;
  } = {},
): Rig {
  const root = tempProject(options.files ?? BUGGY_PROJECT);
  const events = eventsExtension({ external: false, ...options.events });
  const interactions = createInteractions({ events, ...options.interactions });
  const seen: LetherEvent[] = [];
  events.on((event) => { seen.push(event); });
  const agent = createLether({
    root, stateDir: tempState(), model, mode: "accept-edits",
    rules: { allow: ["shell(node --test)", "shell(sleep *)"] }, checks: { test: "node --test" },
    ...(options.headless ? {} : { approve: interactions.approve, ask: interactions.ask }),
    ...options.lether,
    extensions: [events.extension, interactions.extension, ...(options.lether?.extensions ?? [])],
  });
  return { agent, events, interactions, seen, root };
}

/** Every event passes the wire round trip unchanged. */
export function roundTrip(events: ReadonlyArray<LetherEvent>): LetherEvent[] {
  return events.map((event) => decodeEvent(encodeEvent(event)));
}

export function ofType<T extends LetherEvent["type"]>(events: ReadonlyArray<LetherEvent>, type: T): Array<Extract<LetherEvent, { type: T }>> {
  return events.filter((event): event is Extract<LetherEvent, { type: T }> => event.type === type);
}

/** Poll until `check` holds; fails after `ms`. */
export async function until(check: () => boolean, ms = 20_000, what = "condition"): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** True when `expected` appears in `actual` in order, not necessarily next to each other. */
export function subsequence(actual: ReadonlyArray<string>, expected: ReadonlyArray<string>): { ok: boolean; missing?: string; at: number } {
  let at = 0;
  for (const item of expected) {
    const found = actual.indexOf(item, at);
    if (found < 0) return { ok: false, missing: item, at };
    at = found + 1;
  }
  return { ok: true, at };
}

export { tempProject, tempState };
