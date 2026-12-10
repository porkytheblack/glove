/**
 * A thread's conversation store: messages and counters, nothing else.
 *
 * Glove gives an agent its own task and inbox tools when the store keeps
 * tasks or an inbox. A Lether thread's tasks live in the ledger, so its
 * store keeps neither and the model is offered one task tool, not two.
 */
import type { Message, StoreAdapter, TokenConsumptionCounter } from "glove-core";

export class ThreadStore implements StoreAdapter {
  private messages: Message[] = [];
  private usage: Required<TokenConsumptionCounter> = { tokens_in: 0, tokens_out: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  private turns = 0;

  constructor(readonly identifier: string) {}

  async getMessages(): Promise<Message[]> {
    return this.messages;
  }

  async appendMessages(messages: Message[]): Promise<void> {
    this.messages.push(...messages);
  }

  async getTokenCount(): Promise<number> {
    return this.usage.tokens_in + this.usage.tokens_out;
  }

  async addTokens(counter: TokenConsumptionCounter): Promise<void> {
    this.usage.tokens_in += counter.tokens_in;
    this.usage.tokens_out += counter.tokens_out;
    this.usage.cache_creation_input_tokens += counter.cache_creation_input_tokens ?? 0;
    this.usage.cache_read_input_tokens += counter.cache_read_input_tokens ?? 0;
  }

  /** Everything this thread has spent, for the session's totals. */
  async getTokenConsumption(): Promise<TokenConsumptionCounter> {
    return { ...this.usage };
  }

  async getTurnCount(): Promise<number> {
    return this.turns;
  }

  async incrementTurn(): Promise<void> {
    this.turns++;
  }

  async resetCounters(): Promise<void> {
    this.turns = 0;
    this.usage = { tokens_in: 0, tokens_out: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  }
}
