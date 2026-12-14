/**
 * `LetherStore`: one thread's conversation in the project database.
 *
 * Like `ThreadStore` it keeps messages, counters and nothing about tasks or
 * an inbox, so Glove adds no task tool beside the ledger. Messages are held
 * in memory as well: Glove reads the whole conversation before every model
 * call, and the lock on the session makes this handle its only writer.
 */
import type { Message, PermissionStatus, StoreAdapter, TokenConsumptionCounter } from "glove-core";
import type { LetherDatabase } from "./database.js";
import { ContextMeter, addUsage, emptyUsage, type CacheAccounting } from "./pressure.js";

export interface LetherStoreOptions {
  session: string;
  thread: string;
  cacheAccounting?: CacheAccounting;
  /** Called after messages are written, for the session's own bookkeeping. */
  onAppend?: (messages: ReadonlyArray<Message>) => void;
}

interface CounterRow {
  turns: number;
  reported: number;
  counted: number;
  tokens_in: number;
  tokens_out: number;
  cache_creation: number;
  cache_read: number;
}

function permissionKey(tool: string, input: unknown): string {
  return `${tool}\u0000${JSON.stringify(input ?? null)}`;
}

export class LetherStore implements StoreAdapter {
  readonly identifier: string;
  readonly session: string;
  readonly thread: string;
  private readonly messages: Message[] = [];
  private readonly meter: ContextMeter;
  private usage = emptyUsage();
  private turns = 0;

  constructor(private readonly db: LetherDatabase, private readonly options: LetherStoreOptions) {
    this.session = options.session;
    this.thread = options.thread;
    this.identifier = `lether:${options.session}:${options.thread}`;
    this.meter = new ContextMeter(options.cacheAccounting);
    const rows = db.statement("SELECT body FROM messages WHERE session_id = ? AND thread_id = ? ORDER BY seq").all(this.session, this.thread) as Array<{ body: string }>;
    const loaded = rows.map((row) => JSON.parse(row.body) as Message);
    this.messages.push(...loaded);
    this.meter.appended(loaded, rows.map((row) => row.body.length));
    const counters = db.statement("SELECT * FROM counters WHERE session_id = ? AND thread_id = ?").get(this.session, this.thread) as CounterRow | undefined;
    if (counters) {
      this.turns = counters.turns;
      this.meter.state = { reported: counters.reported, counted: counters.counted };
      this.usage = { tokens_in: counters.tokens_in, tokens_out: counters.tokens_out, cache_creation_input_tokens: counters.cache_creation, cache_read_input_tokens: counters.cache_read };
    }
  }

  async getMessages(): Promise<Message[]> {
    return this.messages.slice();
  }

  /** The messages as held, without a copy, for code in this package that only reads. */
  peek(): ReadonlyArray<Message> {
    return this.messages;
  }

  async appendMessages(messages: Message[]): Promise<void> {
    this.append(messages);
  }

  /** Synchronous append, for repairs made before any agent exists. */
  append(messages: ReadonlyArray<Message>): void {
    if (!messages.length) return;
    const bodies = messages.map((message) => JSON.stringify(message));
    const insert = this.db.statement("INSERT INTO messages (session_id, thread_id, seq, body) VALUES (?, ?, ?, ?)");
    this.db.transaction(() => {
      bodies.forEach((body, index) => insert.run(this.session, this.thread, this.messages.length + index, body));
    });
    // The objects themselves are kept, not parsed copies: Glove finds a turn's trigger by identity.
    this.messages.push(...messages);
    this.meter.appended(messages, bodies.map((body) => body.length));
    this.options.onAppend?.(messages);
  }

  /** Context pressure, which core compacts by: see `ContextMeter`. */
  async getTokenCount(): Promise<number> {
    return this.meter.value();
  }

  async addTokens(counter: TokenConsumptionCounter): Promise<void> {
    addUsage(this.usage, counter);
    this.meter.report(counter);
    this.saveCounters();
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
    this.saveCounters();
  }

  /** Called by compaction. Spending is kept: it already happened. */
  async resetCounters(): Promise<void> {
    this.turns = 0;
    this.meter.reset();
    this.saveCounters();
  }

  async getPermission(toolName: string, input?: unknown): Promise<PermissionStatus> {
    const row = this.db.statement("SELECT status FROM permissions WHERE session_id = ? AND thread_id = ? AND key = ?")
      .get(this.session, this.thread, permissionKey(toolName, input)) as { status: PermissionStatus } | undefined;
    return row?.status ?? "unset";
  }

  async setPermission(toolName: string, status: PermissionStatus, input?: unknown): Promise<void> {
    const key = permissionKey(toolName, input);
    if (status === "unset") {
      this.db.statement("DELETE FROM permissions WHERE session_id = ? AND thread_id = ? AND key = ?").run(this.session, this.thread, key);
      return;
    }
    this.db.statement("INSERT INTO permissions (session_id, thread_id, key, status) VALUES (?, ?, ?, ?) ON CONFLICT (session_id, thread_id, key) DO UPDATE SET status = excluded.status")
      .run(this.session, this.thread, key, status);
  }

  private saveCounters(): void {
    const { reported, counted } = this.meter.state;
    const usage = this.usage;
    this.db.statement(`INSERT INTO counters (session_id, thread_id, turns, reported, counted, tokens_in, tokens_out, cache_creation, cache_read)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (session_id, thread_id) DO UPDATE SET turns = excluded.turns, reported = excluded.reported, counted = excluded.counted,
        tokens_in = excluded.tokens_in, tokens_out = excluded.tokens_out, cache_creation = excluded.cache_creation, cache_read = excluded.cache_read`)
      .run(this.session, this.thread, this.turns, reported, counted, usage.tokens_in, usage.tokens_out, usage.cache_creation_input_tokens, usage.cache_read_input_tokens);
  }
}
