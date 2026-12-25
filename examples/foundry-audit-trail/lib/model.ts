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
  if (text === "list") return { call: "list_expenses", input: {} };
  const add = /^add (.+) (\d+(?:\.\d+)?)$/.exec(text);
  if (add) return { call: "add_expense", input: { description: add[1], amount: Number(add[2]) } };
  const edit = /^edit (\S+) (\d+(?:\.\d+)?)$/.exec(text);
  if (edit) return { call: "edit_expense", input: { id: edit[1], amount: Number(edit[2]) } };
  const remove = /^delete (\S+)$/.exec(text);
  if (remove) return { call: "delete_expense", input: { id: remove[1] } };
  const note = /^note: (.+)$/.exec(text);
  if (note) return { call: "glove_foundry_report", input: { summary: "Alex asked for something I can't do", quote: note[1] } };
  return { say: `I don't have a step for: ${text}` };
}

/** AUDIT_MODEL=scripted for the repeatable run; otherwise a real model (ANTHROPIC_API_KEY, or GLOVE_PROVIDER and its key). */
export function model(): ModelAdapter {
  if (process.env.AUDIT_MODEL === "scripted") return new ScriptedModel(script);
  return createAdapter({
    provider: process.env.GLOVE_PROVIDER ?? "anthropic",
    ...(process.env.GLOVE_MODEL ? { model: process.env.GLOVE_MODEL } : {}),
  });
}
