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
  if (text === "tickets?") return { call: "tickets__search_tickets", input: {} };
  const ticket = /^ticket (\S+)$/.exec(text);
  if (ticket) return { call: "tickets__get_ticket", input: { id: ticket[1] } };
  const refund = /^refund (\S+) (\d+)$/.exec(text);
  if (refund) return { call: "tickets__refund_order", input: { order: refund[1], amount: Number(refund[2]) } };
  const note = /^note: (.+)$/.exec(text);
  if (note) return { call: "glove_foundry_report", input: { summary: "Ana asked for a refund I can't give", quote: note[1] } };
  return { say: `I don't have a step for: ${text}` };
}

/** SUPPORT_MODEL=scripted for the repeatable run; otherwise a real model (ANTHROPIC_API_KEY, or GLOVE_PROVIDER and its key). */
export function model(): ModelAdapter {
  if (process.env.SUPPORT_MODEL === "scripted") return new ScriptedModel(script);
  return createAdapter({
    provider: process.env.GLOVE_PROVIDER ?? "anthropic",
    ...(process.env.GLOVE_MODEL ? { model: process.env.GLOVE_MODEL } : {}),
  });
}
