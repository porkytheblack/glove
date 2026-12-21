import { createAdapter } from "glove-core/models/providers";
import type { ModelAdapter } from "glove-core";
import { ScriptedModel, type ScriptContext, type Step } from "./scripted-model.js";

/**
 * The script `pnpm verify` runs with: plain commands, one tool each. A peer's
 * message arrives as a <mesh-message> and its body is run as the same kind of
 * command, so what decides the outcome is the link, not the script. A
 * language model gets the same tools and the same limits.
 */
export function script(text: string, context: ScriptContext): Step {
  const message = /^<mesh-message [^>]*>\n([\s\S]*?)\n<\/mesh-message>/.exec(text);
  if (message) {
    // A reply to something this instance sent: nothing more to do.
    if (/status="replied"/.test(text)) return { say: "Thanks." };
    return command(message[1]!.trim(), context);
  }
  return command(text, context);
}

function command(text: string, context: ScriptContext): Step {
  if (text === "tools?") return { say: JSON.stringify({ offered: context.offered }) };
  if (text === "list") return { call: "list_items", input: {} };
  const add = /^add (.+)$/.exec(text);
  if (add) return { call: "add_item", input: { item: add[1] } };
  const remove = /^remove (.+)$/.exec(text);
  if (remove) return { call: "remove_item", input: { item: remove[1] } };
  // "ask jo: list" sends "list" to jo and waits here for the answer.
  const ask = /^ask (\S+): (.+)$/.exec(text);
  if (ask) return { call: "glove_mesh_send_message", input: { to: ask[1], content: ask[2], blocking: true } };
  return { say: `I don't have a step for: ${text}` };
}

/** HOUSEHOLD_MODEL=scripted for the repeatable run; otherwise a real model (ANTHROPIC_API_KEY, or GLOVE_PROVIDER and its key). */
export function model(): ModelAdapter {
  if (process.env.HOUSEHOLD_MODEL === "scripted") return new ScriptedModel(script);
  return createAdapter({
    provider: process.env.GLOVE_PROVIDER ?? "anthropic",
    ...(process.env.GLOVE_MODEL ? { model: process.env.GLOVE_MODEL } : {}),
  });
}
