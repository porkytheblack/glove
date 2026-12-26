import { createAdapter } from "glove-core/models/providers";
import type { ModelAdapter } from "glove-core";
import { ScriptedModel, type Step } from "./scripted-model.js";

/**
 * The script `pnpm verify` runs with: plain commands, one tool each. A
 * language model gets the same tools and the same limits; this only makes
 * the run repeatable.
 */
export function script(text: string, context: { readonly offered: ReadonlyArray<string>; readonly reports: boolean }): Step {
  if (text === "tools?") return { say: JSON.stringify(context) };
  if (text === "what's on?") return { call: "list_events", input: {} };
  const book = /^book (.+) at (\S+)$/.exec(text);
  if (book) return { call: "create_event", input: { title: book[1], start: book[2], minutes: 30 } };
  const move = /^move (\S+) to (\S+)$/.exec(text);
  if (move) return { call: "move_event", input: { id: move[1], start: move[2] } };
  const share = /^share the deck with (\S+)$/.exec(text);
  if (share) return { call: "share_deck", input: { to: share[1] } };
  const note = /^note: (.+)$/.exec(text);
  if (note) return { call: "glove_foundry_report", input: { summary: "Sam asked for something I can't do", quote: note[1] } };
  return { say: `I don't have a step for: ${text}` };
}

/** CALENDAR_MODEL=scripted for the repeatable run; otherwise a real model (ANTHROPIC_API_KEY, or GLOVE_PROVIDER and its key). */
export function model(): ModelAdapter {
  if (process.env.CALENDAR_MODEL === "scripted") return new ScriptedModel(script);
  return createAdapter({
    provider: process.env.GLOVE_PROVIDER ?? "anthropic",
    ...(process.env.GLOVE_MODEL ? { model: process.env.GLOVE_MODEL } : {}),
  });
}
