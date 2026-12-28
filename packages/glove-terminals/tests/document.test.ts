import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DOCUMENT_BYTES } from "../src/check";
import { readDraft } from "../src/read";
import { BUSES, LISBON, check, documentOf, lineOf, problemsOf, yaml } from "./helpers";

const card = (tab: string, more = "") => `title: T\n${more}tabs:\n  - label: One\n    ${tab.trim().split("\n").join("\n    ")}\n`;
const screen = (rest: string) => `title: T\nstate: {a: 1, list: []}\nlayers:\n  - id: one\n    ${rest.trim().split("\n").join("\n    ")}\n`;

describe("a document that can't work is refused, with the place and the reason", () => {
  const refused: Array<[string, string, RegExp, Parameters<typeof problemsOf>[1]?]> = [
    ["text that can't be read", "title: [", /^: /],
    ["no title", "tabs: [{label: One}]", /^title: /],
    ["a card with no tabs", "title: T", /^tabs: /],
    ["an empty list of tabs", "title: T\ntabs: []", /^tabs: /],
    ["both tabs and layers", "title: T\ntabs: [{label: A}]\nlayers: [{id: b}]", /^: .*not both/],
    ["a tab with no label", "title: T\ntabs: [{id: a}]", /^tabs\[0\]\.label: /],
    ["an input with no label", card("inputs: [{id: a, kind: text}]"), /inputs\[0\]\.label: /],
    ["a button with no label", card("buttons: [{id: a}]"), /buttons\[0\]\.label: /],
    ["an option with no label", card("inputs: [{id: a, kind: choice, label: A, options: [{id: x}]}]"), /options\[0\]\.label: /],
    ["two tabs with the same id", "title: T\ntabs: [{id: a, label: A}, {id: A, label: B}]", /tabs\[1\]\.id: .*"a"/],
    ["two inputs with the same id", card("inputs: [{id: a, kind: text, label: A}, {id: a, kind: text, label: B}]"), /inputs\[1\]\.id: /],
    ["two buttons with the same id", card("buttons: [{id: a, label: A}, {id: a, label: B}]"), /buttons\[1\]\.id: /],
    ["two options with the same id", card("inputs: [{id: c, kind: choice, label: C, options: [{id: a, label: A}, {id: a, label: B}]}]"), /options\[1\]\.id: /],
    ["two items with the same id", card("list: {items: [{id: 1, title: A}, {id: 1, title: B}]}"), /items\[1\]\.id: /],
    ["a choice with no options", card("inputs: [{id: c, kind: choice, label: C}]"), /inputs\[0\]\.options: /],
    ["an unknown kind of input", card("inputs: [{id: c, kind: slider, label: C}]"), /inputs\[0\]\.kind: .*"slider"/],
    ["an unknown operation", card("buttons: [{label: A, on_tap: [{op: explode}]}]"), /on_tap\[0\]\.op: .*"explode"/],
    ["an unknown condition", card("when: {bigger: {path: a, value: 1}}"), /tabs\[0\]\.when: /],
    ["a condition of two kinds at once", screen("when: {exists: a, not: {exists: list}}"), /layers\[0\]\.when: /],
    ["a layer that isn't there", screen("buttons: [{label: A, on_tap: [{op: push, layer: two}]}]"), /layer: .*"two"/],
    ["a stack with a layer that isn't there", `${screen("title: One")}stack: [three]\n`, /stack\[0\]: .*"three"/],
    ["a state key that isn't there", screen("buttons: [{label: A, on_tap: [{op: set, key: b, value: 1}]}]"), /key: .*"b"/],
    ["a list from nowhere", screen("list: {from: nothing}"), /list\.from: .*"nothing"/],
    ["a list with neither items nor from", card("list: {title: A}"), /list: /],
    ["a tool that isn't there", card("buttons: [{label: A, action: {tool: fly}}]"), /action\.tool: .*"fly"/, { hasTool: () => false }],
    ["an account that isn't there", card("buttons: [{label: A, action: {tool: mail, account: work}}]"), /action\.account: .*"work"/, { hasTool: () => true, hasAccount: () => false }],
    ["a cache where there are none", card("buttons: [{label: A, on_tap: [{op: write, cache: shop, write: [{op: delete, table: t, id: 1}]}]}]"), /cache: /],
    ["a cache that isn't there", card("summary: A", "rows: {r: {cache: shop, query: q}}\n"), /rows\.r\.cache: .*"shop"/, { caches: new Map() }],
    ["a query that isn't there", card("summary: A", "rows: {r: {cache: shop, query: q}}\n"), /rows\.r\.query: .*"q"/, { caches: new Map([["shop", { tables: {}, queries: { unpaid: {} } }]]) }],
    ["a table that isn't there", card("buttons: [{label: A, on_tap: [{op: write, cache: shop, write: [{op: delete, table: t, id: 1}]}]}]"), /table: .*"t"/, { caches: new Map([["shop", { tables: { invoices: {} } }]]) }],
    ["rows and state under one name", "title: T\nstate: {r: 1}\nrows: {r: {cache: shop, query: q}}\nlayers: [{id: a}]", /rows\.r: .*state/, { caches: new Map([["shop", { tables: {}, queries: { q: {} } }]]) }],
    ["an item that decides", card("list: {items: [{title: A}], on_tap: [{op: decide}]}"), /list\.on_tap\[0\]: /],
    ["an item that writes", card("list: {items: [{title: A}], on_tap: [{op: write, cache: shop, write: [{op: delete, table: t, id: 1}]}]}"), /list\.on_tap\[0\]: .*button/, { caches: new Map([["shop", { tables: { t: {} } }]]) }],
    ["a button on an item that decides", card("list: {items: [{title: A}], buttons: [{label: B, on_tap: [{op: decide}]}]}"), /list\.buttons\[0\]\.on_tap\[0\]: /],
    ["a button on an item that would decide by itself", card("list: {items: [{title: A}], buttons: [{label: B}]}"), /list\.buttons\[0\]: /],
    ["a secret with nowhere to keep it", card("inputs: [{id: s, kind: secret, label: Key}]"), /inputs\[0\]: /],
    ["a hole in an action that names nothing", card("buttons: [{label: A, action: {tool: t, input: {a: \"{{nobody}}\"}}}]"), /action\.input: \{\{nobody\}\}/],
    ["a hole for an input of another tab", "title: T\ntabs:\n  - {label: A, inputs: [{id: a, kind: text, label: A}]}\n  - {label: B, buttons: [{label: Go, action: {tool: t, input: {a: \"{{$inputs.a}}\"}}}]}", /tabs\[1\].*\$inputs\.a.*same tab/],
    ["one tap that writes to two caches", card("buttons: [{label: A, on_tap: [{op: write, cache: x, write: [{op: delete, table: t, id: 1}]}, {op: write, cache: y, write: [{op: delete, table: t, id: 1}]}]}]"), /on_tap: One tap can write to one cache/, { caches: new Map([["x", { tables: { t: {} } }], ["y", { tables: { t: {} } }]]) }],
    ["a version nobody here reads", `${card("id: a")}version: 2\n`, /^version: /],
  ];
  for (const [name, text, expected, host] of refused) {
    it(name, () => {
      const problems = problemsOf(text, host);
      assert.ok(problems.some((line) => expected.test(line)), `${expected} not in ${JSON.stringify(problems)}`);
    });
  }

  it("one that is larger than the host takes", () => {
    const text = card(`content: "${"x".repeat(DOCUMENT_BYTES)}"`);
    assert.match(problemsOf(text)[0]!, /KiB/);
    assert.deepEqual(problemsOf(text, { maxBytes: 2 * DOCUMENT_BYTES }), []);
  });

  it("and never for how many parts it has", () => {
    const tabs = Array.from({ length: 1_500 }, (_, index) => `  - {id: t${index}, label: Tab ${index}}`).join("\n");
    assert.equal(documentOf(`title: Many\ntabs:\n${tabs}`).tabs!.length, 1_500);
  });
});

describe("anything smaller is left out and reported", () => {
  const smaller: Array<[string, string, RegExp]> = [
    ["an icon nobody has", card("icon: rocket"), /icon: /],
    ["a tone that is none", card("tone: loud"), /tone: /],
    ["a picture that isn't https", card("images: [\"http://example.com/a.png\"]"), /images\[0\]: /],
    ["a picture with a password in its address", card("images: [\"https://a:b@example.com/a.png\"]"), /images\[0\]: /],
    ["a link that isn't https", card("source: {name: S, url: \"javascript:alert(1)\"}"), /source\.url: /],
    ["a fact that is no link", card("facts: [{name: Site, value: \"javascript:alert(1)\", kind: link}]"), /facts\[0\]\.kind: /],
    ["an expiry that is no time", card("id: a", "expires: soon\n"), /expires: /],
    ["an expiry that has passed", card("id: a", "expires: 2020-01-01T00:00:00Z\n"), /expires: /],
    ["a language that is none", card("id: a", "lang: \"??\"\n"), /lang: /],
    ["a background nobody has", "title: T\nbackground: {type: \"acme:floor\"}\nlayers: [{id: a}]", /background: /],
    ["a map with no pins", "title: T\nbackground: {type: map}\nlayers: [{id: a}]", /background: /],
    ["a background on a card", card("id: a", "background: {type: map}\n"), /background: /],
    ["an action on a button that doesn't answer", card("buttons: [{label: A, on_tap: [{op: emit, event: e}], action: {tool: t}}]"), /action: /],
    ["something to fill a place in with", card("inputs: [{id: p, kind: location, label: Where, initial: here}]"), /initial: /],
    ["a hole in text that names nothing", card("summary: \"Hi {{nobody}}\""), /summary: /],
    ["files where none are kept", card("files: [{file: f1, name: A}]"), /files\[0\]: /],
  ];
  for (const [name, text, expected] of smaller) {
    it(name, () => {
      const checked = check(text);
      assert.ok(checked.ok, JSON.stringify(checked));
      assert.ok(checked.leftOut.map(lineOf).some((line) => expected.test(line)), `${expected} not in ${JSON.stringify(checked.leftOut)}`);
    });
  }

  it("a hole that names nothing stays as it was written", () => {
    assert.equal(documentOf(card("summary: \"Hi {{nobody}}\"")).tabs![0]!.summary, "Hi {{nobody}}");
  });

  it("fields nobody knows are ignored", () => {
    const document = documentOf(card("sparkle: yes\nlabels: 3", "colour: red\n"));
    assert.deepEqual(document, { title: "T", tabs: [{ id: "one", label: "One" }] });
  });

  it("an application's own background and icons are taken", () => {
    const text = "title: T\nbackground: {type: \"acme:floor\", on: {tap: [{op: set, key: a, value: \"{{$event.room}}\"}]}}\nstate: {a: null}\nlayers: [{id: a, icon: rocket}]";
    const checked = check(text, { backgrounds: ["acme:floor"], hasIcon: (name) => name === "rocket" });
    assert.ok(checked.ok);
    assert.deepEqual(checked.leftOut, []);
  });

  it("a host's own words on a button are ignored without a word", () => {
    const checked = check(card("buttons: [{label: Pay, does: Nothing at all, unavailable: never, needs_sign_in: true}]"));
    assert.ok(checked.ok);
    assert.deepEqual(checked.leftOut, []);
    assert.deepEqual(checked.document.tabs![0]!.buttons, [{ id: "pay", label: "Pay" }]);
  });
});

describe("ids", () => {
  it("are made from labels, and stay apart", () => {
    const document = documentOf("title: T\ntabs: [{label: Café au lait}, {label: Café au lait}, {label: 你好}]");
    assert.deepEqual(document.tabs!.map((tab) => tab.id), ["cafe-au-lait", "cafe-au-lait-2", "tab-3"]);
  });

  it("are written in one way, wherever they are used", () => {
    const document = documentOf(yaml`
      title: T
      state: {}
      layers:
        - id: First Layer
          inputs: [{id: Your Name, kind: text, label: Name}]
          buttons:
            - {id: Go On, label: Go, on_tap: [{op: push, layer: Second.One}]}
            - {id: Done, label: Done, action: {tool: t, input: {name: "{{$inputs.Your-Name}}"}}}
        - id: Second.One
      stack: [First Layer]
    `);
    const [first, second] = document.layers!;
    assert.equal(first!.id, "first-layer");
    assert.equal(second!.id, "second-one");
    assert.deepEqual(first!.buttons![0]!.on_tap, [{ op: "push", layer: "second-one" }]);
    assert.deepEqual(first!.buttons![1]!.action!.input, { name: "{{$inputs.your-name}}" });
    assert.deepEqual(document.stack, ["first-layer"]);
  });
});

describe("a full screen", () => {
  it("ties each input to a key, and opens a rail or a sheet at first", () => {
    const document = documentOf(LISBON);
    assert.equal(document.layers![1]!.inputs![0]!.bind, "guests");
    assert.deepEqual(document.stack, ["results"]);
    assert.deepEqual(documentOf("title: T\nlayers: [{id: a, kind: detail}]").stack, []);
  });

  it("makes a key for an input that names none", () => {
    const document = documentOf("title: T\nlayers: [{id: a, inputs: [{id: note, kind: text, label: Note, initial: Hello}]}]");
    assert.deepEqual(document.state, { note: "Hello" });
  });

  it("never ties a secret to the state", () => {
    const checked = check("title: T\nstate: {key: null}\nlayers: [{id: a, inputs: [{id: key, kind: secret, label: Key, bind: key}]}]", { keepsSecrets: true });
    assert.ok(checked.ok);
    assert.equal(checked.document.layers![0]!.inputs![0]!.bind, undefined);
    assert.match(checked.leftOut.map(lineOf).join(), /bind: A secret never enters the state/);
  });
});

describe("what was written keeps its type", () => {
  it("text stays text and numbers stay numbers", () => {
    const tab = documentOf(BUSES).tabs![0]!;
    assert.equal(tab.label, "6:30 departure");
    assert.equal(tab.inputs![0]!.initial, 1);
    assert.equal(tab.buttons![0]!.value, "KQ-0630");
  });

  it("the arguments of a call are read like a text", () => {
    const read = readDraft({ document: { title: "T", tabs: [{ label: "A", buttons: [{ label: "Go" }] }] } });
    assert.deepEqual(read.draft, { title: "T", tabs: [{ label: "A", id: "a", buttons: [{ label: "Go", id: "go" }] }] });
  });
});
