import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createCaches, MemoryCacheStore, type CacheEvent, type Caches } from "glove-caches";
import { parse } from "yaml";
import type { TerminalCaches } from "../src/host";
import type { TerminalObject } from "../src/terminal";
import type { AgentTerminals } from "../src/terminals";
import { lineOf, owner, yaml } from "./helpers";
import { opened, press, request, service, tap } from "./service";

// Terminals on the caches of `glove-caches`, with the shop of the protocol.

const SHOP = yaml`
  cache: shop
  version: 1
  about: Invoices and payments for the shop
  tables:
    invoices:
      fields:
        id: text
        customer: text
        total: number
        due: date
        status: {type: text, values: [unpaid, paid], default: unpaid}
        paid_at: {type: timestamp, optional: true}
  queries:
    unpaid:
      sql: select id, customer, concat('KES ', total) as total, due, paid_at from invoices where status = 'unpaid' order by due
    due_by:
      args: {day: date}
      sql: select id, customer, total from invoices where status = 'unpaid' and due <= :day
`;

const UNPAID = yaml`
  title: Unpaid invoices
  rows:
    unpaid: {cache: shop, query: unpaid}
  tabs:
    - id: unpaid
      label: Unpaid
      list:
        from: unpaid
        title: "{{$item.customer}}"
        detail: "{{$item.id}}, due {{$item.due}}"
        value: "{{$item.total}}"
        buttons:
          - id: paid
            label: Mark as paid
            confirm: Mark {{$item.id}} as paid?
            on_tap:
              - op: write
                cache: shop
                write:
                  - op: update
                    table: invoices
                    id: "{{$item.id}}"
                    set: {status: paid}
                    if: {status: unpaid, paid_at: "{{$item.paid_at}}"}
`;

const running: AgentTerminals[] = [];
afterEach(() => { for (const terminals of running.splice(0)) terminals.stop(); });

/** The shop with two invoices, and an agent's terminals that show it. */
async function shop(definition: unknown = parse(SHOP)) {
  let terminals: AgentTerminals | undefined;
  const store = new MemoryCacheStore();
  const books: Caches = createCaches({ store, agent: "ada", checkDesign: async (next) => terminals?.checkDesign(next) ?? [] });
  const caches: TerminalCaches = books;
  const made = await books.define(definition);
  assert.ok(made.ok, JSON.stringify(made));
  const events: CacheEvent[] = [];
  books.watch((event) => { events.push(event); });
  const reply = await books.write({ cache: "shop", write: [
    { op: "insert", table: "invoices", row: { id: "INV-204", customer: "Ann", total: 4200, due: "2026-12-30" } },
    { op: "insert", table: "invoices", row: { id: "INV-205", customer: "Ben", total: 900, due: "2027-01-04" } },
  ] });
  assert.ok(reply.ok, JSON.stringify(reply));
  const started = service({ caches });
  terminals = started.terminals;
  running.push(terminals);
  return { ...started, terminals, books, events };
}

const titles = ({ document }: TerminalObject) => document.tabs![0]!.list!.items!.map((item) => item.title);

describe("terminals on real caches", () => {
  it("show records, write with a tap, and follow what anybody else writes", async () => {
    const { terminals, books, events, errors } = await shop();
    const terminal = await opened(terminals, UNPAID);
    const seen = await terminals.read(terminal.id, { ...owner, card: true });
    assert.deepEqual(seen.document.tabs![0]!.list!.items!.map(({ title, detail, value }) => [title, detail, value]), [["Ann", "INV-204, due 2026-12-30", "KES 4200"], ["Ben", "INV-205, due 2027-01-04", "KES 900"]]);

    const once = request(terminal, tap("unpaid", "paid", { item: "INV-204" }));
    const reply = await terminals.act(terminal.id, once, owner);
    assert.equal(reply.outcome, "done", JSON.stringify(reply.problems));
    assert.deepEqual(titles(await terminals.read(terminal.id, { ...owner, card: true })), ["Ben"]);
    assert.equal((await terminals.act(terminal.id, once, owner)).outcome, "done");
    const changed = events.filter((event) => event.kind === "cache.changed");
    assert.equal(changed.length, 2);
    assert.deepEqual([changed[1]!.cause, changed[1]!.chain, changed[1]!.changes], [
      { kind: "tap", terminal: terminal.id }, [`tap:${terminal.id}:${once.key}`], [{ table: "invoices", op: "update", id: "INV-204", fields: ["status"] }],
    ]);

    await books.write({ cache: "shop", write: [{ op: "insert", table: "invoices", row: { id: "INV-206", customer: "Chep", total: 50, due: "2026-12-27" } }] });
    await terminals.idle();
    assert.deepEqual(titles(await terminals.read(terminal.id, { ...owner, card: true })), ["Chep", "Ben"]);
    assert.deepEqual(errors, []);
  });

  it("hold a tap against what the record says now", async () => {
    const { terminals, books } = await shop();
    const terminal = await opened(terminals, UNPAID);
    await books.write({ cache: "shop", write: [{ op: "update", table: "invoices", id: "INV-204", set: { paid_at: "2026-12-26T09:12:00Z" } }] });
    await terminals.idle();
    // The person still looks at the terminal as it was. Somebody has begun to pay this one.
    assert.equal((await press(terminals, terminal, tap("unpaid", "paid", { item: "INV-204" }))).outcome, "changed");
    assert.equal((await press(terminals, terminal, tap("unpaid", "paid", { item: "INV-205" }))).outcome, "done");
    const { rows } = await books.query({ cache: "shop", sql: "select id, status from invoices order by id" }) as { rows: unknown };
    assert.deepEqual(rows, [{ id: "INV-204", status: "unpaid" }, { id: "INV-205", status: "paid" }]);
  });

  it("are refused when they ask a cache for what it can't do, with the place", async () => {
    const { terminals } = await shop();
    const problems = async (from: string, to: string) => {
      const text = UNPAID.replace(from, to);
      assert.notEqual(text, UNPAID);
      const reply = await terminals.open({ text });
      assert.ok(!reply.ok);
      return reply.problems.map(lineOf);
    };
    assert.deepEqual(await problems("{status: paid}", "{state: paid}"), [
      'tabs[0].list.buttons[0].on_tap[0].write[0].set.state: The table "invoices" has no field "state". It has id, customer, total, due, status and paid_at.',
    ]);
    assert.deepEqual(await problems("query: unpaid}", "query: due_by}"), ["rows.unpaid.args.day: The query needs :day, which is date."]);
    assert.deepEqual(await problems("query: unpaid}", "query: due_by, args: {day: soon}}"), ['rows.unpaid.args.day: Give a day as YYYY-MM-DD, such as 2026-12-26. This is "soon".']);
    assert.deepEqual(await problems("query: unpaid}", "query: unpaid, args: {day: 2026-12-26}}"), ['rows.unpaid.args.day: The query has no argument "day". It has none.']);
  });

  it("an argument that a person types is only ever a value", async () => {
    const { terminals, errors } = await shop();
    const terminal = await opened(terminals, yaml`
      title: Due by a day
      state: {day: "2026-12-31"}
      rows:
        due: {cache: shop, query: due_by, args: {day: "{{day}}"}}
      layers:
        - id: one
          inputs: [{id: day, kind: text, label: Day}]
          list: {from: due, title: "{{$item.customer}}"}
    `);
    assert.deepEqual(terminal.rows!.due!.map((row) => row.customer), ["Ann"]);
    const typed = async (value: string) => (await press(terminals, (await terminals.get(terminal.id))!, { act: "set", key: "day", value })).terminal.rows!.due!.map((row) => row.customer);
    assert.deepEqual(await typed("2027-01-31"), ["Ann", "Ben"]);
    assert.deepEqual(await typed("' or 1=1 --"), []);
    assert.deepEqual(await typed("2026-12-30"), ["Ann"]);
    assert.deepEqual(errors, []);
  });
});

describe("a new design of a cache", () => {
  const next = (change: (design: Record<string, any>) => void) => {
    const design = { ...parse(SHOP), version: 2 };
    change(design);
    return design;
  };

  it("is refused when an open terminal would stop working, and says which and why", async () => {
    const { terminals, books } = await shop();
    const terminal = await opened(terminals, UNPAID);
    const which = `definition: The terminal "Unpaid invoices" (${terminal.id}) is open`;
    const refused = async (design: unknown) => {
      const reply = await books.define(design);
      assert.ok(!reply.ok);
      return reply.problems.map(lineOf);
    };
    const end = "definition: Keep what the terminals need, or change or close them first.";
    assert.deepEqual(await refused(next((design) => { delete design.queries.unpaid; })), [`${which} and shows the query "unpaid", which the new design doesn't have.`, end]);
    assert.deepEqual(await refused(next((design) => { design.queries.unpaid = { args: { most: "number" }, sql: "select id, customer, due, paid_at from invoices where total <= :most" }; })), [
      `${which}, and the query "unpaid" that it shows takes other arguments in the new design: most. The terminal gives it none.`, end,
    ]);
    assert.deepEqual(await refused(next((design) => {
      design.tables.invoices.fields.paid = design.tables.invoices.fields.paid_at;
      delete design.tables.invoices.fields.paid_at;
      design.queries.unpaid.sql = "select id, customer, total, due from invoices";
      design.steps = [{ op: "rename", from: "invoices.paid_at", to: "invoices.paid" }];
    })), [`${which}, and its button "paid" couldn't write any more. The table "invoices" has no field "paid_at". It has id, customer, total, due, status and paid.`, end]);

    assert.equal(await terminals.close(terminal.id), true);
    assert.equal((await books.define(next((design) => { delete design.queries.unpaid; }))).ok, true);
  });

  it("that keeps what they need is taken, and they show what it gives", async () => {
    const { terminals, books, errors } = await shop();
    const terminal = await opened(terminals, UNPAID);
    const reply = await books.define(next((design) => { design.queries.unpaid.sql = "select id, upper(customer) as customer, total, due, paid_at from invoices order by due desc"; }));
    assert.ok(reply.ok, JSON.stringify(reply));
    await terminals.idle();
    assert.deepEqual(titles(await terminals.read(terminal.id, { ...owner, card: true })), ["BEN", "ANN"]);
    assert.deepEqual(errors, []);
  });

  it("a query that fails later leaves the records that were there, and is reported", async () => {
    const { terminals, books, errors } = await shop({ ...parse(SHOP), queries: { unpaid: { sql: "select id, customer, cast(customer as integer) as n from invoices where status = 'paid' or customer <> 'Ben'" } } });
    await books.write({ cache: "shop", write: [{ op: "update", table: "invoices", id: "INV-204", set: { customer: "12" } }] });
    const terminal = await opened(terminals, yaml`
      title: By number
      rows: {all: {cache: shop, query: unpaid}}
      tabs: [{id: a, label: A, list: {from: all, title: "{{$item.customer}}"}}]
    `);
    assert.deepEqual(titles(await terminals.read(terminal.id, { ...owner, card: true })), ["12"]);
    await books.write({ cache: "shop", write: [{ op: "update", table: "invoices", id: "INV-204", set: { customer: "Ann" } }] });
    await terminals.idle();
    assert.deepEqual(titles(await terminals.read(terminal.id, { ...owner, card: true })), ["12"]);
    assert.equal(errors.length, 1);
    assert.match(errors[0]!, /^reading the records of the terminal trm_.*rows\.all\.query: .*"Ann"/);
    await books.write({ cache: "shop", write: [{ op: "update", table: "invoices", id: "INV-204", set: { customer: "13" } }] });
    await terminals.idle();
    assert.deepEqual(titles(await terminals.read(terminal.id, { ...owner, card: true })), ["13"]);
  });
});
