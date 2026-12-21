import { createAdapter } from "glove-core/models/providers";
import type { ModelAdapter } from "glove-core";
import { ScriptedModel, type ScriptContext, type Step } from "./scripted-model.js";

/**
 * The script `pnpm verify` runs with: plain commands, one tool each. A
 * language model gets the same tools and the same limits; this only makes
 * the run repeatable.
 */
export function script(text: string, context: ScriptContext): Step {
  if (text === "tools?") return { say: JSON.stringify({ offered: context.offered, reports: context.reports }) };
  if (text === "memory?") return { say: JSON.stringify({ memory: context.memory }) };
  if (text === "instructions?") return { say: JSON.stringify({ system: context.system }) };
  if (text === "list") return { call: "list_documents", input: {} };
  const open = /^open (\S+)$/.exec(text);
  if (open) return { call: "get_document", input: { id: open[1] } };
  const write = /^write ([^:]+): (.+)$/.exec(text);
  if (write) return { call: "create_document", input: { title: write[1], body: write[2], notes: "First draft." } };
  const edit = /^edit (\S+): (.+)$/.exec(text);
  if (edit) return { call: "edit_document", input: { id: edit[1], body: edit[2] } };
  const remove = /^delete (\S+)$/.exec(text);
  if (remove) return { call: "delete_document", input: { id: remove[1] } };
  const note = /^note: (.+)$/.exec(text);
  if (note) return { call: "glove_foundry_report", input: { summary: "Asked for something I can't do", quote: note[1] } };
  return { say: `I don't have a step for: ${text}` };
}

/** DRIVE_MODEL=scripted for the repeatable run; otherwise a real model (ANTHROPIC_API_KEY, or GLOVE_PROVIDER and its key). */
export function model(): ModelAdapter {
  if (process.env.DRIVE_MODEL === "scripted") return new ScriptedModel(script);
  return createAdapter({
    provider: process.env.GLOVE_PROVIDER ?? "anthropic",
    ...(process.env.GLOVE_MODEL ? { model: process.env.GLOVE_MODEL } : {}),
  });
}
