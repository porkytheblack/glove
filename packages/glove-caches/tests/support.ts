import assert from "node:assert/strict";
import {
  createCaches, MemoryCacheStore,
  type CacheProblem, type Caches, type CachesOptions, type CacheStore, type CacheWritten,
} from "../src/index.js";

// The examples of the specification, as a YAML reader gives them.

export const SHOP = {
  cache: "shop",
  version: 1,
  about: "Invoices and payments for the shop",
  tables: {
    invoices: {
      fields: {
        id: "text",
        customer: "text",
        total: "number",
        due: "date",
        status: { type: "text", values: ["unpaid", "paid"], default: "unpaid" },
        paid_at: { type: "timestamp", optional: true },
      },
    },
    payments: {
      fields: {
        id: "text",
        invoice: "text",
        amount: "number",
        at: "timestamp",
      },
    },
  },
  queries: {
    unpaid: {
      about: "Invoices still to be paid, soonest due first",
      sql: "select id, customer, concat('KES ', total) as total, due from invoices where status = 'unpaid' order by due\n",
    },
    due_by: {
      about: "Unpaid invoices due by a given day",
      args: { day: "date" },
      sql: "select id, customer, total from invoices where status = 'unpaid' and due <= :day\n",
    },
  },
};

export const PAYMENT = {
  cache: "shop",
  key: "payment-8842",
  write: [
    { op: "insert", table: "payments", row: { id: "P-8842", invoice: "INV-204", amount: 4200, at: "2026-12-26T09:12:00Z" } },
    { op: "update", table: "invoices", id: "INV-204", set: { status: "paid", paid_at: "2026-12-26T09:12:00Z" }, if: { status: "unpaid" } },
  ],
};

/** What the button "Mark as paid" writes for the item with this id. */
export const markAsPaid = (id: string) => ({
  cache: "shop",
  write: [{ op: "update", table: "invoices", id, set: { status: "paid" }, if: { status: "unpaid" } }],
});

export const NOW = "2026-12-26T09:12:01Z";

export interface Opened {
  readonly store: CacheStore;
  readonly caches: Caches;
}

/** The shop, with nothing in it. */
export async function openShop(options: Partial<CachesOptions> = {}): Promise<Opened> {
  const store = options.store ?? new MemoryCacheStore();
  const caches = createCaches({ store, agent: "kiosk", now: () => new Date(NOW), ...options });
  accepted(await caches.define(SHOP));
  return { store, caches };
}

export const invoice = (id: string | number, more: Record<string, unknown> = {}) => ({ id, customer: "Ann", total: 4200, due: "2026-12-30", ...more });

/** Add invoices. */
export async function bill(caches: Caches, ...rows: ReadonlyArray<Record<string, unknown>>): Promise<CacheWritten> {
  return accepted(await caches.write({ cache: "shop", write: rows.map((row) => ({ op: "insert", table: "invoices", row })) }));
}

type Reply = { readonly ok: true } | { readonly ok: false; readonly problems: ReadonlyArray<CacheProblem> };

export function accepted<R extends Reply>(reply: R): Extract<R, { ok: true }> {
  assert.ok(reply.ok, reply.ok ? undefined : said(reply.problems).join("\n"));
  return reply as Extract<R, { ok: true }>;
}

export function refused<R extends Reply>(reply: R): Extract<R, { ok: false }> {
  assert.equal(reply.ok, false, `expected a refusal, and got ${JSON.stringify(reply)}`);
  return reply as Extract<R, { ok: false }>;
}

/** Each problem as `place: what is wrong`. */
export function said(problems: ReadonlyArray<CacheProblem>): string[] {
  return problems.map(({ at, problem }) => `${at}: ${problem}`);
}

/** Only where the problems are. */
export function places(reply: Reply): string[] {
  return refused(reply).problems.map((problem) => problem.at);
}

export async function rows(caches: Caches, sql: string, args?: Record<string, unknown>, cache = "shop"): Promise<ReadonlyArray<Readonly<Record<string, unknown>>>> {
  return accepted(await caches.query({ cache, sql, ...(args ? { args } : {}) })).rows;
}

/** Every record of a table, by its key. */
export async function records(caches: Caches, table: string, cache = "shop"): Promise<ReadonlyArray<Readonly<Record<string, unknown>>>> {
  return rows(caches, `select * from ${table} order by 1`, undefined, cache);
}
