import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { Glove, type Message, type ModelAdapter, type PromptRequest, type ToolCallContext, type ToolResultData } from "glove-core";
import {
  cacheTools, createCaches, describeCaches, MemoryCacheStore, mountCaches, parseCacheDefinition,
  type CacheChanged, type Caches, type CachesOptions, type MountCachesOptions,
} from "../src/index.js";
import { accepted, bill, invoice, markAsPaid, NOW, openShop, PAYMENT, records, SHOP } from "./support.js";

type Call = readonly [tool: "define" | "write" | "query", input: unknown];

/** An agent whose model makes these calls, one in each step, and what each came to. */
async function converse(options: Partial<MountCachesOptions>, ...calls: Call[]): Promise<{ caches: Caches; results: ToolResultData[]; requests: PromptRequest[] }> {
  const requests: PromptRequest[] = [];
  const model: ModelAdapter = {
    name: "scripted",
    setSystemPrompt() {},
    async prompt(request) {
      requests.push({ ...request, messages: structuredClone(request.messages) });
      const call = calls[requests.length - 1];
      const tool_calls = call && [{ id: String(requests.length), tool_name: `glove_cache_${call[0]}`, input_args: call[1] }];
      return { messages: [{ sender: "agent", text: call ? "" : "Done", ...(tool_calls ? { tool_calls } : {}) }], tokens_in: 0, tokens_out: 0 };
    },
  };
  const builder = new Glove({ model, systemPrompt: "Help", compaction_config: { compaction_instructions: "Summarize" } });
  const caches = mountCaches(builder, { store: new MemoryCacheStore(), agent: "kiosk", now: () => new Date(NOW), ...options });
  const glove = builder.build();
  await glove.processRequest("Hi");
  const results = (await glove.store.getMessages()).flatMap((message: Message) => message.tool_results ?? []).map((result) => result.result);
  assert.equal(results.length, calls.length);
  return { caches, results, requests };
}

/** The place and the words of each problem in a refusal. */
function why(result: ToolResultData): string[] {
  assert.equal(result.status, "error");
  return (result.data as { problems: Array<{ at: string; problem: string }> }).problems.map(({ at, problem }) => `${at}: ${problem}`);
}

const byName = (caches: Caches, name: Call[0]) => cacheTools(caches).find((tool) => tool.name === `glove_cache_${name}`)!;
const call = (caches: Caches, [name, input]: Call): Promise<ToolResultData> => byName(caches, name).do(input, undefined as never, undefined as never);

describe("an agent with caches", () => {
  it("makes one, writes to it and reads it", async () => {
    const { results, caches } = await converse({},
      ["query", {}],
      ["define", SHOP],
      ["write", { cache: "shop", write: [{ op: "insert", table: "invoices", row: invoice("INV-204") }, { op: "insert", table: "invoices", row: invoice("INV-205", { customer: "Ben", total: 80 }) }] }],
      ["write", PAYMENT],
      ["query", { cache: "shop", query: "unpaid" }],
      ["query", { cache: "shop", sql: "select sum(amount) as total from payments where invoice = :id", args: { id: "INV-204" } }],
      ["query", {}],
      ["query", { cache: "shop" }],
    );
    assert.deepEqual(results.map((result) => result.status), Array(8).fill("success"));
    assert.deepEqual(results[0].data, { note: "You have no caches yet. glove_cache_define makes one.", caches: [] });
    assert.deepEqual(results[1].data, { cache: "shop", version: 1, created: true });
    assert.deepEqual(results[2].data, { revision: 2, changes: [{ table: "invoices", op: "insert", id: "INV-204" }, { table: "invoices", op: "insert", id: "INV-205" }] });
    assert.deepEqual(results[3].data, { revision: 3, changes: [{ table: "payments", op: "insert", id: "P-8842" }, { table: "invoices", op: "update", id: "INV-204", fields: ["status", "paid_at"] }] });
    assert.deepEqual(results[4].data, { columns: ["id", "customer", "total", "due"], rows: [{ id: "INV-205", customer: "Ben", total: "KES 80", due: "2026-12-30" }] });
    assert.deepEqual(results[5].data, { columns: ["total"], rows: [{ total: 4200 }] });
    const design = results[7].data;
    assert.deepEqual(results[6].data, { caches: [design] });
    // What it is shown can be sent again: as it is it changes nothing, and with the next version it is a new design.
    const { records: counts, ...definition } = design as { records: unknown; version: number };
    assert.deepEqual(counts, { invoices: 2, payments: 1 });
    assert.equal(accepted(await caches.define(definition)).created, false);
    accepted(await caches.define({ ...definition, version: definition.version + 1, about: "Changed" }));
  });

  it("knows which caches it has before it asks", async () => {
    const { store, caches } = await openShop();
    accepted(await caches.define({ cache: "books", version: 3, tables: { books: { fields: { id: "text" } } } }));
    accepted(await createCaches({ store, agent: "other" }).define({ ...SHOP, cache: "secret" }));
    const lines = (requests: PromptRequest[]) => requests[0].messages.map((message) => message.text).filter((text) => text.startsWith("Your caches"));
    assert.deepEqual(lines((await converse({ store })).requests), [
      "Your caches, for records that last. glove_cache_query shows their design and reads them.\n- books, version 3\n- shop, version 1: Invoices and payments for the shop. Queries: unpaid and due_by",
    ]);
    assert.deepEqual(lines((await converse({ store, describe: false })).requests), []);
    assert.deepEqual(lines((await converse({})).requests), [], "nothing is said when there are none");
  });

  it("can have those lines saved with the conversation", async () => {
    const { store } = await openShop();
    const { requests } = await converse({ store, delivery: "history" }, ["query", {}]);
    for (const { messages } of requests) assert.equal(messages.filter((message) => message.text.includes("- shop, version 1")).length, 1);
  });

  it("isn't told about records, and long lines are cut", async () => {
    const { store, caches } = await openShop();
    await bill(caches, invoice("INV-1", { customer: "a secret name" }));
    for (let index = 0; index < 45; index++) accepted(await caches.define({ cache: `c${String(index).padStart(2, "0")}`, version: 1, about: index ? undefined : `long\n\n${"word ".repeat(100)}`, tables: { t: { fields: { id: "text" } } } }));
    const text = await describeCaches(createCaches({ store, agent: "kiosk" }))({} as never) as string;
    const lines = text.split("\n");
    assert.equal(lines.length, 1 + 40 + 1);
    assert.equal(lines.at(-1), "- and 6 more");
    assert.match(lines[1], /^- c00, version 1: long word word .*…$/);
    for (const line of lines) assert.ok(line.length <= 200, line);
    assert.doesNotMatch(text, /secret/);
  });
});

describe("what a tool says when it refuses", () => {
  it("is everything that is wrong, where it is, and what to do", async () => {
    const { results } = await converse({},
      ["define", { ...SHOP, version: 0, tables: { ...SHOP.tables, customers: { fields: { name: "string" } } } }],
      ["define", SHOP],
      ["write", { cache: "shop", write: [{ op: "insert", table: "invoices", row: { id: "INV-1", customer: "Ann", total: "lots", due: "soon" } }] }],
      ["query", { cache: "shop", sql: "select id, amount from invoices" }],
      ["define", { ...SHOP, version: 2, tables: { invoices: SHOP.tables.invoices } }],
    );
    assert.equal(results[0].message, "Nothing changed. Put these right, and send the whole definition again.");
    assert.deepEqual(why(results[0]), [
      "version: Give a whole number from 1 up. This is 0.",
      `tables.customers.fields.name: "string" isn't a type. A field is text, integer, number, boolean, date, timestamp or json.`,
      `tables.customers.fields: The table has no field "id" to tell its records apart. Add it, or name another field in "key".`,
    ]);
    assert.equal(results[2].message, "Nothing was written. Put these right, and send the whole write again.");
    assert.deepEqual(results[2].data, {
      reason: "invalid",
      problems: [
        { at: "write[0].row.total", problem: `Give a number, such as 42.5. This is "lots".`, table: "invoices", id: "INV-1", field: "total" },
        { at: "write[0].row.due", problem: `Give a day as YYYY-MM-DD, such as 2026-12-26. This is "soon".`, table: "invoices", id: "INV-1", field: "due" },
      ],
    });
    assert.equal(results[3].message, "The query can't run. Put this right, and send it again.");
    assert.deepEqual(why(results[3]), [`sql: There is no column "amount". invoices has id, customer, total, due, status and paid_at.`]);
    assert.match(why(results[4])[0], /^tables\.payments: The table "payments" is not in the new definition/);
  });

  it("tells an `if` that no longer holds from a mistake", async () => {
    const { store, caches } = await openShop();
    await bill(caches, invoice("INV-204", { status: "paid" }));
    const { results: [result] } = await converse({ store }, ["write", markAsPaid("INV-204")]);
    assert.deepEqual([result.status, result.message, (result.data as { reason: string }).reason], [
      "error", "Nothing was written: the record has changed, and an if no longer holds. Look at the record again before you decide what to do.", "condition",
    ]);
  });

  it("answers input of any shape, as nothing checks it on the way", async () => {
    const { results } = await converse({}, ["define", "shop"], ["write", null], ["query", "unpaid"], ["query", { cache: 5 }], ["query", { cache: "nope" }], ["write", { cache: "nope", write: "x" }]);
    assert.deepEqual(results.map((result) => result.status), ["error", "error", "success", "error", "error", "error"]);
    assert.deepEqual(why(results[4]), [`cache: There is no cache "nope". There are none yet.`]);
  });
});

describe("a write whose key was used", () => {
  it("says that nothing was written now, when the key was used, and what to do", async () => {
    const { store, caches } = await openShop();
    await bill(caches, invoice("INV-204"));
    const { results } = await converse({ store, now: () => new Date("2026-12-27T08:00:00Z") }, ["write", PAYMENT], ["write", { ...PAYMENT, write: [{ op: "delete", table: "invoices", id: "INV-204" }] }]);
    const [first, again] = results.map((result) => result.data as { note?: string; repeated?: boolean; revision: number; changes: unknown[] });
    assert.deepEqual([first.note, first.repeated], [undefined, undefined]);
    assert.equal(again.note, `Nothing was written now. The key "payment-8842" was used at 2026-12-27T08:00:00Z, and what follows is what that write did. If this is the same thing arriving again, all is well. If it is a new write, send it again with a new key.`);
    assert.deepEqual([again.repeated, again.revision, again.changes], [true, first.revision, first.changes]);
    assert.equal((await records(caches, "invoices")).length, 1);
  });

  it("a write that changes nothing says so too", async () => {
    const { store, caches } = await openShop();
    await bill(caches, invoice("INV-204"));
    const { results: [result] } = await converse({ store }, ["write", { cache: "shop", write: [{ op: "update", table: "invoices", id: "INV-204", set: { status: "unpaid" } }] }]);
    assert.deepEqual(result.data, { note: "Nothing changed: the records hold this already.", revision: 2, changes: [] });
  });
});

describe("a query with many rows", () => {
  it("is cut at 200, and says how many there are", async () => {
    const { store, caches } = await openShop();
    await bill(caches, ...Array.from({ length: 205 }, (_, index) => invoice(`INV-${index}`, { total: index })));
    const { results: [cut, whole] } = await converse({ store }, ["query", { cache: "shop", query: "unpaid" }], ["query", { cache: "shop", sql: "select id from invoices limit 200" }]);
    const data = cut.data as { rows: unknown[]; truncated: boolean; note: string };
    assert.deepEqual([data.rows.length, data.truncated, data.note], [200, true, "These are the first 200 of 205 rows. Narrow the query, let it count or add up, or go on with LIMIT and OFFSET."]);
    assert.deepEqual(Object.keys(whole.data as object), ["columns", "rows"]);
  });
});

describe("where a write came from", () => {
  /** The events of what the model writes. */
  async function events(options: Partial<MountCachesOptions>): Promise<CacheChanged[]> {
    const { store, caches } = await openShop();
    const heard: CacheChanged[] = [];
    caches.watch((event) => void (event.kind === "cache.changed" && heard.push(event)));
    await converse({ store, ...options }, ["write", { cache: "shop", write: [{ op: "insert", table: "invoices", row: invoice("INV-1") }] }]);
    return heard;
  }

  it("is a turn, unless the host says more", async () => {
    assert.deepEqual((await events({})).map(({ cause, chain }) => ({ cause, chain })), [{ cause: { kind: "turn" }, chain: [] }]);
    const seen: Array<ToolCallContext | undefined> = [];
    const context = async (call?: ToolCallContext) => {
      seen.push(call);
      return { cause: { kind: "event", id: "e1" }, chain: ["event:e1", "run:7"] };
    };
    assert.deepEqual((await events({ context })).map(({ cause, chain }) => ({ cause, chain })), [{ cause: { kind: "event", id: "e1" }, chain: ["event:e1", "run:7"] }]);
    assert.equal(seen[0]?.name, "glove_cache_write");
    assert.ok(seen[0]?.uid);
    assert.deepEqual((await events({ context: () => ({ chain: ["run:7"] }) }))[0].cause, { kind: "turn" });
    assert.deepEqual((await events({ context: () => undefined }))[0].chain, []);
  });
});

describe("when the store fails", () => {
  it("the model hears that it did, and the write isn't tried again behind its back", async () => {
    const store = new MemoryCacheStore();
    const { caches } = await openShop({ store });
    await bill(caches, invoice("INV-204"));
    let commits = 0;
    const failing = Object.assign(Object.create(store) as MemoryCacheStore, { commit: async () => { commits++; throw new Error("the disk is full"); } });
    const { results: [result] } = await converse({ store: failing }, ["write", PAYMENT]);
    assert.deepEqual([result.status, result.message], ["error", "The place where caches are kept failed: the disk is full. If this was a write, it may or may not have gone through. Look before you write again, or send it again with the key it had."]);
    assert.equal(commits, 1);
  });

  it("a turn goes on without the list of caches", async () => {
    const warned = mock.method(console, "warn", () => {});
    try {
      const failing = Object.assign(new MemoryCacheStore(), { list: async () => { throw new Error("gone"); } });
      const { requests } = await converse({ store: failing });
      assert.ok(requests[0].messages.some((message) => message.text === "Your caches can't be read at the moment."));
      assert.equal(warned.mock.callCount(), 1);
    } finally {
      warned.mock.restore();
    }
  });
});

describe("the tools", () => {
  it("say what they do to anyone who asks for permission", async () => {
    const { caches } = await openShop();
    assert.deepEqual(cacheTools(caches).map(({ name, access }) => [name, access]), [["glove_cache_define", "write"], ["glove_cache_write", "write"], ["glove_cache_query", "read"]]);
    const group = { include: () => false, filter: (tools: readonly unknown[]) => tools };
    for (const tool of cacheTools(caches, group as never)) assert.deepEqual([tool.group?.include, tool.group?.filter], [group.include, group.filter]);
  });

  it("have a schema that says what each takes, and what it needs", async () => {
    const { caches } = await openShop();
    const schemas = Object.fromEntries(cacheTools(caches).map((tool) => [tool.name, tool.jsonSchema as { type: string; required?: string[]; properties: Record<string, unknown> }]));
    assert.deepEqual(Object.entries(schemas).map(([name, { type, required = [], properties }]) => [name, type, required, Object.keys(properties)]), [
      ["glove_cache_define", "object", ["cache", "version", "tables"], ["cache", "version", "about", "tables", "queries", "steps"]],
      ["glove_cache_write", "object", ["cache", "write"], ["cache", "key", "write"]],
      ["glove_cache_query", "object", [], ["cache", "query", "sql", "args"]],
    ]);
  });

  it("can be left out of a turn like any others", async () => {
    const { requests } = await converse({ include: () => false });
    assert.deepEqual(requests[0].tools?.filter((tool) => tool.name.startsWith("glove_cache")), []);
  });

  it("can leave the design to somebody else, and the agent still writes and reads", async () => {
    const { store, caches } = await openShop();
    const { requests, results } = await converse({ store, include: (tool) => tool.name !== "glove_cache_define" },
      ["define", { ...SHOP, version: 2, about: "Mine now" }],
      ["write", { cache: "shop", write: [{ op: "insert", table: "invoices", row: invoice("INV-1") }] }],
      ["query", { cache: "shop", sql: "select id from invoices" }],
    );
    assert.deepEqual(requests[0].tools?.map((tool) => tool.name).filter((name) => name.startsWith("glove_cache")), ["glove_cache_write", "glove_cache_query"]);
    assert.deepEqual(results.map((result) => result.status), ["error", "success", "success"]);
    assert.equal((await caches.definition("shop"))?.version, 1);
  });

  it("need a Glove that takes context, unless nothing is to be described", async () => {
    const folded: string[] = [];
    const target = { fold: (tool: { name: string }) => void folded.push(tool.name) };
    const options: CachesOptions = { store: new MemoryCacheStore(), agent: "a" };
    assert.throws(() => mountCaches(target as never, options), /addContextProvider.*describe: false/s);
    assert.deepEqual(folded, []);
    mountCaches(target as never, { ...options, describe: false });
    assert.equal(folded.length, 3);
  });

  it("the SQL that the description promises works", async () => {
    const { caches } = await openShop();
    await bill(caches, invoice("INV-1", { total: 100, due: "2026-12-30" }), invoice("INV-2", { customer: "Ben", total: 20.25, due: "2026-11-02" }), invoice("INV-3", { total: 9, due: "2027-01-15", status: "paid", paid_at: "2026-12-24T08:00:00Z" }));
    accepted(await caches.define({ cache: "people", version: 1, tables: { people: { fields: { id: "text", data: "json" } } } }));
    accepted(await caches.write({ cache: "people", write: [{ op: "insert", table: "people", row: { id: "1", data: { city: "Nairobi" } } }] }));
    const { description } = byName(caches, "query");
    const cases: Array<[words: string[], sql: string, rows: unknown[]]> = [
      [["WHERE", "ORDER BY", "LIMIT", "OFFSET"], "select id from invoices where total > 5 order by total desc limit 1 offset 1", [{ id: "INV-2" }]],
      [["JOIN", "subqueries"], "select a.id from invoices a join (select max(total) as top from invoices) b on a.total = b.top", [{ id: "INV-1" }]],
      [["GROUP BY", "HAVING", "count", "sum"], "select customer, count(*) as n, sum(total) as total from invoices group by customer having count(*) > 1", [{ customer: "Ann", n: 2, total: 109 }]],
      [["DISTINCT"], "select distinct customer from invoices order by customer", [{ customer: "Ann" }, { customer: "Ben" }]],
      [["WITH", "UNION"], "with a as (select id from invoices where total < 10) select id from a union select 'none' order by id", [{ id: "INV-3" }, { id: "none" }]],
      [["CASE", "IN", "BETWEEN"], "select case when total between 10 and 50 then 'some' else 'other' end as size from invoices where id in ('INV-1', 'INV-2') order by id", [{ size: "other" }, { size: "some" }]],
      [["LIKE", "ILIKE", "lower"], "select lower(customer) as name from invoices where customer like 'B%' and customer ilike 'bEN'", [{ name: "ben" }]],
      [["coalesce", "nullif", "round"], "select coalesce(nullif(customer, 'Ben'), 'nobody') as name, round(total, 1) as total from invoices where id = 'INV-2'", [{ name: "nobody", total: 20.3 }]],
      [["||", "concat"], "select id || '!' as a, concat('KES ', total) as b from invoices where id = 'INV-1'", [{ a: "INV-1!", b: "KES 100" }]],
      [["avg", "min", "max", "string_agg"], "select avg(total) as a, min(total) as b, max(due) as c, string_agg(id, ' ') as d from invoices where customer = 'Ann'", [{ a: 54.5, b: 9, c: "2027-01-15", d: "INV-1 INV-3" }]],
      [["row_number", "rank", "lag", "lead", "OVER"], "select id, row_number() over (order by total) as n, rank() over (partition by customer order by total) as r, lag(id) over (order by total) as before, lead(id) over (order by total) as after from invoices order by n limit 1", [{ id: "INV-3", n: 1, r: 1, before: null, after: "INV-2" }]],
      [["current_date", "due + 7", "now()"], "select id from invoices where due + 7 < current_date and paid_at is null and now() > '2026-01-01T00:00:00Z'", [{ id: "INV-2" }]],
      [["now() - interval '7 days'", "UTC"], "select id from invoices where paid_at > now() - interval '7 days'", [{ id: "INV-3" }]],
      [["date_trunc", "to_char", "extract"], "select date_trunc('month', due)::date as month, to_char(due, 'YYYY-MM') as text, extract(year from due) as year from invoices where id = 'INV-3'", [{ month: "2027-01-01", text: "2027-01", year: 2027 }]],
    ];
    for (const [words, sql, expected] of cases) {
      for (const word of words) assert.ok(description.includes(word), `the description says nothing of ${word}`);
      const result = await call(caches, ["query", { cache: "shop", sql }]);
      assert.deepEqual([result.message, (result.data as { rows?: unknown }).rows], [undefined, expected], sql);
    }
    assert.ok(description.includes("data->>'city'"));
    assert.deepEqual((await call(caches, ["query", { cache: "people", sql: "select id from people where data->>'city' = :city", args: { city: "Nairobi" } }])).data, { columns: ["id"], rows: [{ id: "1" }] });
  });

  it("the examples in the descriptions are right", async () => {
    const { caches } = await openShop();
    const text = byName(caches, "define").description;
    const steps = text.match(/\{"op":[^}]*\}/g)!.map((example) => JSON.parse(example));
    assert.equal(steps.length, 4);
    assert.deepEqual(parseCacheDefinition({ ...SHOP, version: 2, steps }).steps, steps);
    const field = JSON.parse(text.match(/\{"type":.*?\}/)![0]);
    accepted(await caches.define({ cache: "c", version: 1, tables: { t: { fields: { id: "text", status: field } } } }));
  });
});
