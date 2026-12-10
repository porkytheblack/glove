/**
 * Context pressure: how full the model's context is, as opposed to how many
 * tokens a conversation has cost.
 *
 * Glove compacts when `store.getTokenCount()` reaches the limit. Summing every
 * request's usage would make that number grow with the number of steps, not
 * with the size of the conversation, so an agent making fifty tool calls
 * would compact every few steps. The pressure is instead the size of the
 * last request plus its output, plus an estimate of what has been appended
 * since, and never less than an estimate of the visible conversation.
 */
import type { Message, TokenConsumptionCounter } from "glove-core";

/**
 * How a provider reports prompt-cache tokens. Anthropic reports cache reads
 * and writes apart from `tokens_in`; OpenAI-style providers count them inside
 * it. `auto` treats them as separate when they exceed `tokens_in`, which a
 * subset never can.
 */
export type CacheAccounting = "auto" | "separate" | "included";

/** A rough token count for serialized text; deliberately on the high side. */
export function estimateTokens(chars: number): number {
  return Math.ceil(chars / 4);
}

/** The prompt size of one request, counting cached tokens once whatever the convention. */
export function promptTokens(counter: TokenConsumptionCounter, accounting: CacheAccounting = "auto"): number {
  const cached = (counter.cache_read_input_tokens ?? 0) + (counter.cache_creation_input_tokens ?? 0);
  const separate = accounting === "separate" || (accounting === "auto" && cached > counter.tokens_in);
  return counter.tokens_in + (separate ? cached : 0);
}

/** What a store must remember between processes to keep measuring pressure. */
export interface PressureState {
  /** Prompt plus output of the last request since the last reset, 0 when none. */
  reported: number;
  /** How many messages the store held when `reported` was taken. */
  counted: number;
}

/**
 * Keeps the per-message sizes of a conversation and the last reported
 * request. Both stores use it, so they agree on the number core compacts by.
 */
export class ContextMeter {
  private sizes: number[] = [];
  /** Index of the newest compaction summary; Glove shows nothing before it. */
  private compactionAt = 0;
  state: PressureState = { reported: 0, counted: 0 };

  constructor(private readonly accounting: CacheAccounting = "auto") {}

  /** Record appended messages and the length of each one's serialized form. */
  appended(messages: ReadonlyArray<Message>, chars: ReadonlyArray<number>): void {
    messages.forEach((message, index) => {
      if (message.is_compaction) this.compactionAt = this.sizes.length;
      this.sizes.push(chars[index]!);
    });
  }

  /** A request finished: its prompt and output are now the measure. */
  report(counter: TokenConsumptionCounter): void {
    this.state = { reported: promptTokens(counter, this.accounting) + counter.tokens_out, counted: this.sizes.length };
  }

  /** Compaction started over: nothing reported since. */
  reset(): void {
    this.state = { reported: 0, counted: this.sizes.length };
  }

  value(): number {
    const sum = (from: number) => {
      let total = 0;
      for (let index = Math.max(0, from); index < this.sizes.length; index++) total += this.sizes[index]!;
      return total;
    };
    const visible = estimateTokens(sum(this.compactionAt));
    const { reported, counted } = this.state;
    return Math.max(visible, reported ? reported + estimateTokens(sum(counted)) : 0);
  }
}

export function emptyUsage(): Required<TokenConsumptionCounter> {
  return { tokens_in: 0, tokens_out: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
}

export function addUsage(total: Required<TokenConsumptionCounter>, counter: TokenConsumptionCounter): void {
  total.tokens_in += counter.tokens_in;
  total.tokens_out += counter.tokens_out;
  total.cache_creation_input_tokens += counter.cache_creation_input_tokens ?? 0;
  total.cache_read_input_tokens += counter.cache_read_input_tokens ?? 0;
}
