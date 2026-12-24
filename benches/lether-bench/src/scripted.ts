/**
 * A model that plays a fixed script per thread, for offline runs.
 *
 * Adapted from Lether's own test helper (packages/lether/tests/helpers.ts),
 * which is not exported. The difference is token accounting: a scripted run
 * should exercise every metric column, so each request reports token counts
 * estimated as characters / 4, and a simulated prompt cache counts the part
 * of a request that repeats the previous request of the same thread as read
 * from the cache. None of these numbers is a model measurement.
 */
import type { Message, ModelAdapter, ModelPromptResult, PromptRequest } from "glove-core";

export interface View {
  /** The newest tool results, as text. */
  lastResult: string;
  /** Every message the model was sent, as text. */
  transcript: string;
}

export type Step =
  | { say: string }
  | { call: string; input: Record<string, unknown> }
  | { calls: Array<{ call: string; input: Record<string, unknown> }> }
  | ((view: View) => Step);

/** Per thread id ("root", or "th_2" and so on, read from the system prompt). */
export type Script = Record<string, Step[]>;

/** Characters per token for the estimate. A common rule of thumb for English and code; not a tokenizer. */
export const CHARS_PER_TOKEN = 4;
/** Below this many tokens of shared prefix the simulated cache reports no hit, as providers do. */
const MIN_CACHED_PREFIX_TOKENS = 1024;

export function estimateTokens(chars: number): number {
  return Math.ceil(chars / CHARS_PER_TOKEN);
}

function messageText(message: Message): string {
  const results = (message.tool_results ?? []).map((result) => JSON.stringify(result.result)).join("\n");
  const calls = (message.tool_calls ?? []).map((call) => JSON.stringify({ tool: call.tool_name, input: call.input_args })).join("\n");
  return [message.text, calls, results].filter(Boolean).join("\n");
}

function commonPrefix(a: string, b: string): number {
  const max = Math.min(a.length, b.length);
  let i = 0;
  while (i < max && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}

export class ScriptedModel implements ModelAdapter {
  readonly name: string;
  /** Every request, in order, with the thread it was for. */
  readonly requests: Array<{ thread: string; tools: string[]; lastResult: string }> = [];
  private system = "";
  private readonly position = new Map<string, number>();
  private readonly previous = new Map<string, string>();
  private calls = 0;

  constructor(private readonly scripts: Script, name = "scripted") {
    this.name = name;
  }

  setSystemPrompt(systemPrompt: string): void {
    this.system = systemPrompt;
  }

  async prompt(request: PromptRequest): Promise<ModelPromptResult> {
    const system = this.system;
    const thread = /You are thread (th_\d+)/.exec(system)?.[1] ?? "root";
    const transcript = request.messages.map(messageText).join("\n---\n");
    const withResults = [...request.messages].reverse().find((message) => message.tool_results?.length);
    const view: View = { lastResult: withResults ? messageText(withResults) : "", transcript };
    const tools = (request.tools ?? []).map((tool) => tool.name);
    this.requests.push({ thread, tools, lastResult: view.lastResult });

    const script = this.scripts[thread];
    if (!script) throw new Error(`No script for ${thread}.`);
    const at = this.position.get(thread) ?? 0;
    this.position.set(thread, at + 1);
    let step = script[at];
    if (!step) throw new Error(`The script for ${thread} ran out at step ${at + 1}. Last result: ${view.lastResult.slice(0, 400)}`);
    while (typeof step === "function") step = step(view);

    let reply: Message;
    if ("say" in step) {
      reply = { sender: "agent", text: step.say };
    } else {
      const calls = "calls" in step ? step.calls : [step];
      reply = { sender: "agent", text: "", tool_calls: calls.map((call) => ({ tool_name: call.call, input_args: call.input, id: `call_${++this.calls}` })) };
    }

    // Simulated prompt cache: the request as one string, tools and system first as providers render them.
    const rendered = [system, ...(request.tools ?? []).map((tool) => `${tool.name}: ${tool.description}`), transcript].join("\n");
    const shared = commonPrefix(this.previous.get(thread) ?? "", rendered);
    this.previous.set(thread, rendered);
    const cached = estimateTokens(shared) >= MIN_CACHED_PREFIX_TOKENS ? shared : 0;
    return {
      messages: [reply],
      // Anthropic's convention: tokens_in counts only what was not read from the cache.
      tokens_in: estimateTokens(rendered.length - cached),
      tokens_out: Math.max(1, estimateTokens(messageText(reply).length)),
      cache_read_input_tokens: Math.floor(cached / CHARS_PER_TOKEN),
      cache_creation_input_tokens: 0,
    };
  }

  /** How many steps of a thread's script were played. */
  played(thread = "root"): number {
    return this.position.get(thread) ?? 0;
  }
}

/** The same ending said enough times to outlast the completion gate's rounds (default 3, so 4 replies). */
export function insist(text: string, times = 4): Step[] {
  return Array.from({ length: times }, () => ({ say: text }));
}
