/**
 * A thread's conversation store: messages and counters, nothing else.
 *
 * Glove gives an agent its own task and inbox tools when the store keeps
 * tasks or an inbox. A Lether thread's tasks live in the ledger, so its
 * store keeps neither and the model is offered one task tool, not two.
 */
import type { Message, StoreAdapter, TokenConsumptionCounter } from "glove-core";
import { ContextMeter, addUsage, emptyUsage, type CacheAccounting } from "./store/pressure.js";

export class ThreadStore implements StoreAdapter {
  private messages: Message[] = [];
  private usage = emptyUsage();
  private turns = 0;
  private readonly meter: ContextMeter;

  constructor(readonly identifier: string, options: { cacheAccounting?: CacheAccounting } = {}) {
    this.meter = new ContextMeter(options.cacheAccounting);
  }

  async getMessages(): Promise<Message[]> {
    return this.messages;
  }

  async appendMessages(messages: Message[]): Promise<void> {
    this.messages.push(...messages);
    this.meter.appended(messages, messages.map((message) => JSON.stringify(message).length));
  }

  /** Context pressure, which core compacts by: see `ContextMeter`. Not what the thread has spent. */
  async getTokenCount(): Promise<number> {
    return this.meter.value();
  }

  async addTokens(counter: TokenConsumptionCounter): Promise<void> {
    addUsage(this.usage, counter);
    this.meter.report(counter);
  }

  /** Everything this thread has spent, compactions included, for cost reporting. */
  async getTokenConsumption(): Promise<TokenConsumptionCounter> {
    return { ...this.usage };
  }

  async getTurnCount(): Promise<number> {
    return this.turns;
  }

  async incrementTurn(): Promise<void> {
    this.turns++;
  }

  /** Called by compaction. Spending is kept: it already happened. */
  async resetCounters(): Promise<void> {
    this.turns = 0;
    this.meter.reset();
  }
}
