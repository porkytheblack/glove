import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { workOut, type ActContext } from "../src/act";
import { checkDocument } from "../src/check";
import { merge, setInState } from "../src/change";
import type { DataFields, TerminalInput } from "../src/document";
import { runOperations } from "../src/operations";
import { fillData, fillText, fillValue, fillWrite, holds, readPath } from "../src/path";
import { previewText, presentTerminal } from "../src/present";
import { readDraft } from "../src/read";
import { fillTemplate, readTemplate, type TerminalTemplate } from "../src/template";
import type { StoredTerminal, TerminalAct, TerminalReader } from "../src/terminal";
import { readValue } from "../src/values";
import { BUSES, LISBON, check, documentOf, owner, stored, stranger, yaml } from "./helpers";

const present = (terminal: StoredTerminal, reader: TerminalReader = owner) =>
  presentTerminal(terminal, reader, { url: "https://go.example.com/t/pV3x", agent: { name: "Ada", works_for: "Jo" }, takesFiles: true });

describe("one terminal in four formats", () => {
  const written = {
    yaml: yaml`
      title: Confirm your order
      tabs:
        - id: order
          label: Order 204
          headline:
            value: 4.50
            kind: price
          inputs:
            - id: qty
              kind: number
              label: How many
              initial: 2
          buttons:
            - id: buy
              label: Buy
              style: primary
            - id: skip
              label: Not now
              quiet: true
              skip_inputs: true
    `,
    json: JSON.stringify({
      title: "Confirm your order",
      tabs: [{
        id: "order", label: "Order 204", headline: { value: "4.50", kind: "price" },
        inputs: [{ id: "qty", kind: "number", label: "How many", initial: 2 }],
        buttons: [{ id: "buy", label: "Buy", style: "primary" }, { id: "skip", label: "Not now", quiet: true, skip_inputs: true }],
      }],
    }),
    toml: `title = "Confirm your order"
[[tabs]]
id = "order"
label = "Order 204"
headline = { value = "4.50", kind = "price" }
[[tabs.inputs]]
id = "qty"
kind = "number"
label = "How many"
initial = 2
[[tabs.buttons]]
id = "buy"
label = "Buy"
style = "primary"
[[tabs.buttons]]
id = "skip"
label = "Not now"
quiet = true
skip_inputs = true
`,
    xml: `<title>Confirm your order</title>
<tabs>
  <item id="order" label="Order 204">
    <headline value="4.50" kind="price"/>
    <inputs>
      <item id="qty" kind="number" label="How many" initial="2"/>
    </inputs>
    <buttons>
      <item id="buy" label="Buy" style="primary"/>
      <item id="skip" label="Not now" quiet="true" skip_inputs="true"/>
    </buttons>
  </item>
</tabs>`,
  } as const;

  const documents = Object.entries(written).map(([format, text]) => {
    const read = readDraft({ text, format: format as keyof typeof written });
    assert.deepEqual([...read.problems, ...read.leftOut], [], format);
    const checked = checkDocument(read.draft, {});
    assert.ok(checked.ok, format);
    return [format, checked.document] as const;
  });

  for (const [format, draft] of documents) {
    it(`reads ${format}`, () => {
      assert.deepEqual(draft, {
        title: "Confirm your order",
        tabs: [{
          id: "order", label: "Order 204", headline: { value: "4.50", kind: "price" },
          inputs: [{ id: "qty", kind: "number", label: "How many", initial: 2 }],
          buttons: [{ id: "buy", label: "Buy", style: "primary" }, { id: "skip", label: "Not now", quiet: true, skip_inputs: true }],
        }],
      });
    });
  }

  it("and the document's other examples", () => {
    for (const text of [BUSES, LISBON]) assert.deepEqual(check(text).leftOut, []);
  });
});

describe("holes", () => {
  const scope = {
    unpaid: [{ id: "INV-203", total: 5 }, { id: "INV-204", total: 1200, tags: ["late", "big"], paid: false }],
    selected: "INV-204", nothing: null, words: "see {{selected}}", rows: [10, 20], $item: { id: 7, name: "Amina" }, $index: 0,
  };

  it("follow a field, an id, a position and a key", () => {
    assert.equal(readPath("unpaid.INV-204.total", scope), 1200);
    assert.equal(readPath("unpaid.@selected.total", scope), 1200);
    assert.equal(readPath("unpaid.0.total", scope), 5);
    assert.equal(readPath("rows.1", scope), 20);
    for (const path of ["unpaid.INV-9.total", "unpaid.@nothing.total", "unpaid.@missing.total", "missing.a", "unpaid.toString", "rows.length"]) assert.equal(readPath(path, scope), undefined, path);
  });

  it("alone keep the value, and in text write it out", () => {
    assert.equal(fillValue("{{unpaid.INV-204.total}}", scope), 1200);
    assert.deepEqual(fillValue(" {{ unpaid.INV-204.tags }} ", scope), ["late", "big"]);
    assert.equal(fillText("{{unpaid.INV-204.tags}} · {{unpaid.INV-204.paid}} · [{{nothing}}]", scope), "late, big · no · []");
  });

  it("are never searched for in what fills one", () => {
    assert.equal(fillText("Note: {{words}}", scope), "Note: see {{selected}}");
    assert.equal(fillValue("{{words}}", scope), "see {{selected}}");
  });

  it("that nobody declared stay as they were written", () => {
    assert.equal(fillText("{{whatever}} and {{ not a path! }} and {{selected}}", scope), "{{whatever}} and {{ not a path! }} and INV-204");
  });

  it("that find nothing never take a condition of a write away", () => {
    const write = [{ op: "update", table: "invoices", id: "{{$item.id}}", set: { status: "paid", note: "{{$item.note}}" }, if: { status: "{{$item.status}}", owner: "{{$item.ownr}}", tags: ["{{$item.tag}}"] } }];
    assert.deepEqual(fillWrite(write, { $item: { id: 7, status: "unpaid", tag: "" } }), [
      { op: "update", table: "invoices", id: 7, set: { status: "paid" }, if: { status: "unpaid", owner: null, tags: [""] } },
    ]);
    assert.deepEqual(fillWrite([{ op: "delete", table: "invoices", id: 1 }], {}), [{ op: "delete", table: "invoices", id: 1 }]);
  });

  it("that find nothing take their field away in data", () => {
    assert.deepEqual(fillData({ to: "{{$item.name}}", by: "Paid by {{nothing}}", list: ["{{missing_value}}", "{{nothing}}", "a"], n: 0 }, { ...scope, missing_value: undefined }), { to: "Amina", list: ["a"], n: 0 });
  });
});

describe("conditions", () => {
  const scope = { a: 2, empty: "", no: false, list: [], filled: ["x"], zero: 0, b: "2" };
  const cases: Array<[Parameters<typeof holds>[0], boolean]> = [
    [{ exists: "a" }, true], [{ exists: "empty" }, false], [{ exists: "no" }, false], [{ exists: "list" }, false],
    [{ exists: "filled" }, true], [{ exists: "zero" }, true], [{ exists: "missing" }, false],
    [{ equals: { path: "a", value: "2" } }, true], [{ equals: { path: "a", value: "{{b}}" } }, true], [{ equals: { path: "a", value: 3 } }, false],
    [{ in: { path: "b", values: [1, 2] } }, true], [{ in: { path: "b", values: [] } }, false],
    [{ not: { exists: "a" } }, false], [{ all: [{ exists: "a" }, { exists: "empty" }] }, false], [{ any: [{ exists: "a" }, { exists: "empty" }] }, true],
    [{ all: [] }, true], [{ any: [] }, false],
  ];
  for (const [condition, expected] of cases) it(`${JSON.stringify(condition)} ${expected ? "holds" : "doesn't"}`, () => assert.equal(holds(condition, scope), expected));
});

describe("operations", () => {
  const run = (operations: Parameters<typeof runOperations>[0], state: DataFields = {}, stack: string[] = [], extra = {}) => runOperations(operations, { state, stack }, (now) => now, extra);

  it("run in order, each on what the one before left", () => {
    const { state, events } = run([{ op: "set", key: "a", value: 1 }, { op: "set", key: "b", value: "{{a}}" }, { op: "emit", event: "e", payload: { b: "{{b}}" } }], { a: 0, b: 0 });
    assert.deepEqual([state, events], [{ a: 1, b: 1 }, [{ event: "e", payload: { b: 1 } }]]);
  });

  it("toggle a switch, and an entry of a list", () => {
    assert.equal(run([{ op: "toggle", key: "a" }], { a: true }).state.a, false);
    assert.equal(run([{ op: "toggle", key: "a" }], { a: null }).state.a, true);
    assert.deepEqual(run([{ op: "toggle", key: "a", value: 2 }], { a: ["1", "2"] }).state.a, ["1"]);
    assert.deepEqual(run([{ op: "toggle", key: "a", value: "3" }], { a: null }).state.a, ["3"]);
  });

  it("open a layer once, and close it with what is above it", () => {
    assert.deepEqual(run([{ op: "push", layer: "b" }], {}, ["a"]).stack, ["a", "b"]);
    assert.deepEqual(run([{ op: "push", layer: "a" }], {}, ["a", "b", "c"]).stack, ["a"]);
    assert.deepEqual(run([{ op: "pop" }], {}, ["a", "b"]).stack, ["a"]);
    assert.deepEqual(run([{ op: "pop", layer: "a" }], {}, ["a", "b"]).stack, []);
    assert.deepEqual(run([{ op: "pop", layer: "z" }], {}, ["a"]).stack, ["a"]);
  });
});

describe("the values people give", () => {
  const input = (kind: TerminalInput["kind"], more: Partial<TerminalInput> = {}): TerminalInput => ({ id: "i", kind, label: "I", ...more });
  const options = [{ id: "a", label: "A" }, { id: "2", label: "B" }];
  const cases: Array<[string, TerminalInput, unknown, unknown]> = [
    ["a number from text", input("number"), " 4.5 ", 4.5],
    ["a day", input("date"), "2028-02-29", "2028-02-29"],
    ["one option by its id", input("choice", { options }), 2, "2"],
    ["several options, each once", input("choice", { options, multiple: true }), ["a", "a", 2], ["a", "2"]],
    ["an approximate place", input("location"), { lat: -1.28637, lng: 36.81724, accuracy_m: 12 }, { lat: -1.29, lng: 36.82, accuracy_m: 1000 }],
    ["an exact place", input("location", { precision: "exact" }), { lat: -1.28637, lng: 36.81724, accuracy_m: 12.4 }, { lat: -1.28637, lng: 36.81724, accuracy_m: 12 }],
    ["a phone number", input("phone"), "+254 712 345 678", "+254 712 345 678"],
  ];
  for (const [name, kind, given, expected] of cases) it(name, () => assert.deepEqual(readValue(kind, given as never), { value: expected }));
  const wrong: Array<[string, TerminalInput, unknown]> = [
    ["not a number", input("number"), "four"], ["no such day", input("date"), "2027-02-29"], ["not an option", input("choice", { options }), "c"],
    ["two where one is asked for", input("choice", { options }), ["a", "2"]], ["a file nobody gave", input("file"), ["f1"]], ["nowhere on earth", input("location"), { lat: 95, lng: 0 }],
    ["not an address", input("email"), "jo at example"], ["a secret among the others", input("secret"), "x"],
  ];
  for (const [name, kind, given] of wrong) it(name, () => assert.ok("problem" in readValue(kind, given as never)));
});

describe("changes", () => {
  it("merge by id and replace any other list whole", () => {
    const before = { title: "T", tabs: [{ id: "a", label: "A", facts: [{ name: "x", value: "1" }, { name: "y", value: "2" }], inputs: [{ id: "c", options: [{ id: "1", label: "One" }, { id: "2", label: "Two" }] }] }, { id: "b", label: "B" }] };
    const after = merge(before, { prompt: "New", tabs: [{ id: "b", remove: true }, { id: "a", facts: [{ name: "z", value: "3" }], inputs: [{ id: "c", options: [{ id: "2", label: "Zwei" }, { id: "3", label: "Three" }] }] }, { id: "d", label: "D" }] });
    assert.deepEqual(after, {
      title: "T", prompt: "New",
      tabs: [{ id: "a", label: "A", facts: [{ name: "z", value: "3" }], inputs: [{ id: "c", options: [{ id: "1", label: "One" }, { id: "2", label: "Zwei" }, { id: "3", label: "Three" }] }] }, { id: "d", label: "D" }],
    });
    assert.equal(before.tabs.length, 2);
  });

  it("reach one value of the state by its path", () => {
    const state = { listings: [{ id: "l1", price: 1 }, { id: "l2", price: 2 }], a: { b: { c: 1 } } };
    assert.deepEqual(setInState(state, "listings.l2.price", 80), { state: { listings: [{ id: "l1", price: 1 }, { id: "l2", price: 80 }], a: { b: { c: 1 } } } });
    assert.deepEqual(setInState(state, "a.b.d", 2), { state: { ...state, a: { b: { c: 1, d: 2 } } } });
    assert.ok("problem" in setInState(state, "listings.l9.price", 80));
  });
});

describe("what a reader gets", () => {
  it("a card with its holes filled and nothing hidden in it", () => {
    const object = present(stored(yaml`
      title: Order
      tabs:
        - id: a
          label: A
          facts:
            - {name: Site, value: "https://example.com/x", kind: link}
          buttons:
            - {id: buy, label: Buy, action: {tool: buy_ticket, input: {seats: "{{$inputs.seats}}", fare: KQ-1}}}
          inputs: [{id: seats, kind: number, label: Seats}]
        - {id: b, label: B, when: {exists: $data.nothing}}
    `, { data: {} }, { hasTool: () => true, hasData: true }));
    assert.deepEqual(object.document.tabs!.map((tab) => tab.id), ["a"]);
    const [button] = object.document.tabs![0]!.buttons!;
    assert.deepEqual(button, { id: "buy", label: "Buy", does: "Runs buy_ticket with seats: [Seats], fare: KQ-1." });
    assert.deepEqual(object.links, { acts: "https://go.example.com/t/pV3x/acts", stream: "https://go.example.com/t/pV3x/stream" });
  });

  it("a full screen, or the same as a card", () => {
    const terminal = stored(LISBON, { state: { ...documentOf(LISBON).state, selected: "l2" }, stack: ["results", "stay"] });
    const screen = present(terminal);
    assert.equal(screen.document.layers!.length, 2);
    assert.equal(screen.document.layers![1]!.title, "{{listings.@selected.name}}");
    assert.equal(screen.document.layers![1]!.buttons![0]!.value, undefined);
    assert.deepEqual(screen.stack, ["results", "stay"]);
    const card = present(terminal, { ...owner, card: true });
    assert.equal(card.state, undefined);
    assert.deepEqual(card.document.tabs!.map((tab) => [tab.id, tab.label]), [["results", "12 to 15 December"], ["stay", "Baixa studio"]]);
    assert.equal(card.document.tabs![1]!.buttons![0]!.confirm, "Reserve at €95 a night?");
    assert.deepEqual(card.document.tabs![1]!.inputs, [{ id: "guests", kind: "number", label: "Guests", initial: 2 }]);
  });

  it("without buttons when access is reduced, only the title to sign in, and nothing for nobody", () => {
    const terminal = stored(BUSES);
    const reduced = present(terminal, { access: "reduced" });
    assert.equal(reduced.document.tabs![0]!.buttons, undefined);
    assert.equal(reduced.links.acts, undefined);
    const signIn = present(terminal, { access: "sign_in", sign_in_url: "https://a.example/in" });
    assert.deepEqual([signIn.document, signIn.links, signIn.sign_in_url], [{ title: "Which bus?" }, {}, "https://a.example/in"]);
    assert.deepEqual(present(terminal, { access: "none" }).document, { title: "" });
  });

  it("answers without what isn't theirs to read", () => {
    const answer = {
      tab: "early", button: "pick", label: "Pick this one", inputs: { seats: 2 }, by: { id: "usr_81", name: "Jo", outside: false }, via: "tap" as const, at: "2026-12-26T09:14:03Z",
      action: { state: "done" as const, note: "Ticket 7741 booked" }, call: { tool: "book", input: { card: "x" } }, secrets: [{ input: "pin", reference: "vault://vlt_1/pin" }], state: { a: 1 },
    };
    const terminal = stored(BUSES, { answers: [answer], status: "resolved" });
    const own = present(terminal).answers[0]!;
    assert.deepEqual([own.action, own.secrets, "call" in own, own.state], [{ state: "done", note: "Ticket 7741 booked" }, [{ input: "pin" }], false, undefined]);
    assert.deepEqual(present(terminal, stranger).answers[0]!.action, { state: "done" });
    assert.deepEqual(present(terminal, { access: "reduced" }).answers[0]!.inputs, {});
  });

  it("a preview without what will change", () => {
    const terminal = stored("title: Stay at {{name}}\nprompt: \"From {{price}} a night\"\nstate: {name: Alfama, price: €120}\nlayers: [{id: a, title: A}]");
    assert.equal(previewText(terminal, terminal.document.prompt!), "From a night");
  });
});

describe("what an act comes to", () => {
  const context = (more: Partial<ActContext> = {}): ActContext => ({ reader: owner, by: { outside: false }, via: "tap", now: new Date("2026-12-26T09:00:00Z"), revision: 1, ...more });
  const work = (terminal: StoredTerminal, act: TerminalAct, more: Partial<ActContext> = {}) => workOut(terminal, act, context(more));
  const lisbon = (selected: string | null = null, stack = ["results"]) => stored(LISBON, { state: { ...documentOf(LISBON).state, selected }, stack });

  it("never anything on what is hidden or not on the screen", () => {
    assert.deepEqual(work(lisbon(), { act: "tap", tab: "stay", button: "reserve" }), { ok: false, outcome: "unchanged" });
    assert.deepEqual(work(stored(BUSES), { act: "tap", tab: "early", button: "buy" }), { ok: false, outcome: "unchanged" });
    assert.deepEqual(work(stored(BUSES), { act: "tap", tab: "never", button: "pick" }), { ok: false, outcome: "unchanged" });
    assert.deepEqual(work(stored(BUSES), { act: "set", key: "price", value: 1 }), { ok: false, outcome: "unchanged" });
    assert.deepEqual(work(lisbon(), { act: "set", key: "listings", value: [] }), { ok: false, outcome: "unchanged" });
    assert.deepEqual(work(lisbon(), { act: "event", event: "select", data: { id: "l9" } }), { ok: false, outcome: "unchanged" });
  });

  it("a pin and a row do the same", () => {
    const pin = work(lisbon(), { act: "event", event: "select", data: { id: "l2" } });
    const row = work(lisbon(), { act: "tap", tab: "results", item: "l2" });
    for (const step of [pin, row]) {
      assert.ok(step.ok);
      assert.equal(step.state.selected, "l2");
      assert.deepEqual(step.stack, ["results", "stay"]);
      assert.equal(step.decides, false);
    }
  });

  it("an input on a full screen is read as its kind", () => {
    const at = lisbon("l1", ["results", "stay"]);
    const step = work(at, { act: "set", key: "guests", value: "3" });
    assert.ok(step.ok);
    assert.equal(step.state.guests, 3);
    assert.deepEqual(work(at, { act: "set", key: "guests", value: "many" }), { ok: false, outcome: "invalid", problems: [{ input: "guests", problem: "This takes a number." }] });
  });

  it("closing closes what is above as well", () => {
    const step = work(lisbon("l1", ["results", "stay"]), { act: "close", layer: "results" });
    assert.ok(step.ok);
    assert.deepEqual(step.stack, []);
  });
});

describe("templates", () => {
  const invoice = (): TerminalTemplate => {
    const read = readTemplate({ text: yaml`
      template: invoice
      about: One invoice, with a way to chase it
      data:
        type: object
        required: [number, customer, total]
        properties:
          number: {type: string}
          customer: {type: string}
          total: {type: string}
          due: {type: string, format: date}
      document:
        title: Invoice {{$data.number}}
        tabs:
          - id: invoice
            label: "{{$data.customer}}"
            headline:
              value: "{{$data.total}}"
              kind: price
            facts:
              - {name: Due, value: "{{$data.due}}"}
            buttons:
              - {id: remind, label: Send a reminder, style: primary}
              - {id: later, label: Not now, quiet: true}
    ` });
    assert.ok("template" in read, JSON.stringify(read));
    return read.template;
  };
  const fill = (template: TerminalTemplate, text: string) => fillTemplate(template, readDraft({ text: `template: x\ndata:\n${text.replace(/^/gm, "  ")}` }).data);

  it("are filled, checked against their schema, and never guess", () => {
    const filled = fill(invoice(), "number: 204\ncustomer: Amina\ntotal: 4.50");
    assert.ok("draft" in filled, JSON.stringify(filled));
    assert.deepEqual(filled.data, { number: "204", customer: "Amina", total: "4.50" });
    const { template: _name, ...rest } = filled.draft;
    const terminal = { ...stored("title: T\ntabs: [{label: A}]"), document: rest as never, data: filled.data };
    const object = present(terminal);
    assert.equal(object.document.title, "Invoice 204");
    assert.deepEqual(object.document.tabs![0]!.headline, { value: "4.50", kind: "price" });
    assert.equal(object.document.tabs![0]!.facts, undefined);
    assert.ok("problems" in fill(invoice(), "number: 1\ncustomer: Amina"));
    assert.ok("problems" in fill(invoice(), "number: 1\ncustomer: Amina\ntotal: 1\ndue: soon"));
  });

  it("only fill holes with what they are given", () => {
    const filled = fill(invoice(), 'number: "{{$data.total}}"\ncustomer: "Amina</label><button>"\ntotal: "9"');
    assert.ok("draft" in filled);
    const terminal = { ...stored("title: T\ntabs: [{label: A}]"), document: filled.draft as never, data: filled.data };
    assert.equal(present(terminal).document.title, "Invoice {{$data.total}}");
  });

  it("written as code get the same protection", () => {
    const code: TerminalTemplate = { template: "greeting", document: (data) => ({ title: `Hello ${String(data.name)}`, tabs: [{ label: "A" }] }) };
    const filled = fillTemplate(code, readDraft({ text: 'data: {name: "{{$data.secret}} x"}' }).data);
    assert.ok("draft" in filled);
    const terminal = { ...stored("title: T\ntabs: [{label: A}]"), document: filled.draft as never, data: filled.data };
    assert.equal(present(terminal).document.title, "Hello {{$data.secret}} x");
  });

  it("that can't be used are refused with the place", () => {
    const at = (text: string) => { const read = readTemplate({ text }); return "problems" in read ? read.problems.map((one) => one.at) : []; };
    assert.deepEqual(at("template: open\ndocument: {title: T}"), ["template"]);
    assert.deepEqual(at("template: Big Name\ndocument: {title: T}"), ["template"]);
    assert.deepEqual(at("template: a"), ["document"]);
    assert.deepEqual(at("template: a\ndata: {type: array}\ndocument: {title: T}"), ["data"]);
    assert.deepEqual(at("template: a\ndata: {type: object, properties: {a: {type: nonsense}}}\ndocument: {title: T}"), ["data"]);
  });
});
