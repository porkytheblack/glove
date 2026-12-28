import assert from "node:assert/strict";
import type { DataFields } from "../src/document";
import type { TerminalCaches, TerminalsConfig } from "../src/host";
import { MemoryTerminalStore } from "../src/store";
import type { ActRequest, StoredTerminal, TerminalAct, TerminalReader } from "../src/terminal";
import { createTerminals, type AgentTerminals } from "../src/terminals";
import { owner } from "./helpers";

/** The terminals of one agent, with everything it was told. */
export function service(options: Partial<TerminalsConfig> = {}) {
  const store = options.store ?? new MemoryTerminalStore();
  const woken: string[] = [];
  const told: string[] = [];
  const lines: Array<string | undefined> = [];
  const errors: string[] = [];
  const terminals = createTerminals({
    store,
    agent: "ada",
    link: (terminal) => `https://ada.example/t/${terminal.token}`,
    wake: async (_terminal, note) => { woken.push(note); },
    tell: async (_terminal, { note }) => { told.push(note); },
    answered: ({ line }) => { lines.push(line); },
    failed: (error, doing) => { errors.push(`${doing}: ${error instanceof Error ? error.message : String(error)}`); },
    ...options,
  });
  return { store, terminals, woken, told, lines, errors };
}

export async function opened(terminals: AgentTerminals, text: string): Promise<StoredTerminal> {
  const reply = await terminals.open({ text });
  assert.ok(reply.ok, JSON.stringify(reply));
  assert.deepEqual(reply.leftOut, []);
  return reply.terminal;
}

let requests = 0;
export function request(terminal: { revision: number }, ...acts: TerminalAct[]): ActRequest {
  return { key: `request-${++requests}`, revision: terminal.revision, acts };
}

export const tap = (tab: string, button: string, more: Partial<Extract<TerminalAct, { act: "tap" }>> = {}): TerminalAct => ({ act: "tap", tab, button, ...more });

export function press(terminals: AgentTerminals, terminal: StoredTerminal, act: TerminalAct, reader: TerminalReader = owner) {
  return terminals.act(terminal.id, request(terminal, act), reader);
}

/** One cache with invoices, which can be told to break at a given moment. */
export class ShopCache implements TerminalCaches {
  invoices: DataFields[] = [
    { id: 1, customer: "Amina", total: 1200, state: "open" },
    { id: 2, customer: "Brian", total: 800, state: "open" },
    { id: 3, customer: "Chep", total: 300, state: "paid" },
  ];
  readonly writes: Array<{ key: string; write: ReadonlyArray<DataFields> }> = [];
  readonly contexts: unknown[] = [];
  readonly receipts = new Map<string, Awaited<ReturnType<TerminalCaches["write"]>>>();
  queries = 0;
  /** Called after a write is stored and before anybody hears of it. */
  afterWrite: () => void | Promise<void> = () => undefined;
  private readonly listeners = new Set<(event: { cache: string }) => void>();

  async definition(cache: string) {
    return cache === "shop" ? { tables: { invoices: {} }, queries: { unpaid: {}, by_customer: { args: { customer: {} } } } } : undefined;
  }

  async query({ query, args = {} }: { query: string; args?: DataFields }) {
    this.queries++;
    const rows = query === "unpaid" ? this.invoices.filter((one) => one.state === "open") : this.invoices.filter((one) => one.customer === args.customer);
    return { ok: true as const, rows: rows.map((row) => ({ ...row })) };
  }

  async write({ key, write }: { cache: string; key: string; write: ReadonlyArray<DataFields> }, context: unknown) {
    const before = this.receipts.get(key);
    if (before) return before;
    this.contexts.push(context);
    const refused = write.find((one) => !this.invoices.some((row) => row.id === one.id && Object.entries((one.if ?? {}) as DataFields).every(([field, value]) => row[field] === value)));
    const reply = refused
      ? { ok: false as const, reason: "condition" as const, problems: [{ at: "write[0].if", problem: "It is not like that any more." }] }
      : { ok: true as const };
    if (!refused) {
      this.invoices = this.invoices.map((row) => write.reduce<DataFields>((now, one) => one.id === row.id ? { ...now, ...(one.set as DataFields) } : now, row));
      this.writes.push({ key, write });
    }
    this.receipts.set(key, reply);
    await this.afterWrite();
    if (!refused) this.changed();
    return reply;
  }

  changed(): void {
    for (const listener of this.listeners) listener({ cache: "shop" });
  }

  watch(listener: (event: { cache: string }) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
}
