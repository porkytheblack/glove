import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { afterEach, describe, it } from "node:test";
import { parse } from "yaml";
import {
  createTerminals, describeProblems, drawDraft, isBlank, mountTerminals, MemoryTerminalStore, OBJECT_TYPE, runOperations, scopeOf,
  type AgentTerminals, type DataFields, type StoredTerminal, type TerminalObject, type TerminalReader, type TerminalsConfig,
} from "../src/index";
import { createTerminalHandler } from "../src/http";
import { createTerminalPage } from "../src/page";
import { agent, call } from "./agent";
import { BUSES, LISBON, yaml } from "./helpers";
import { opened, request, tap } from "./service";

// The checklist of docs/terminals.md, line by line, and every example in it.

const text = await readFile(new URL("../docs/terminals.md", import.meta.url), "utf8");

/** The lines of one part of the checklist. */
function lines(part: string): string[] {
  const from = text.indexOf(`### ${part}\n`);
  const [section = ""] = text.slice(from + part.length + 5).split(/\n##/, 1);
  return [...section.matchAll(/^- \[ \] (.+)$/gm)].map((line) => line[1]!);
}

const tested = new Map<string, string[]>();
function every(part: string, tests: Record<string, () => void | Promise<void>>): void {
  tested.set(part, Object.keys(tests));
  describe(part, () => { for (const [line, test] of Object.entries(tests)) it(line, test); });
}

const jo: TerminalReader = { access: "full", by: { id: "usr_81", name: "Jo", outside: false } };
const running: AgentTerminals[] = [];
afterEach(() => { for (const terminals of running.splice(0)) terminals.stop(); });

/** One process of a host: what it keeps, and what it told the agent. */
function host(config: Partial<TerminalsConfig> = {}) {
  const store = config.store ?? new MemoryTerminalStore();
  const woken: string[] = [];
  const terminals = createTerminals({
    store, agent: "ada", link: ({ token }) => `https://ada.example/t/${token}`,
    wake: async (_terminal, note) => { woken.push(note); },
    tell: async (_terminal, { note }) => { woken.push(note); },
    ...config,
  });
  running.push(terminals);
  return { store, terminals, woken };
}

/** An agent with terminals, whose model says what it is given. */
async function talking(...replies: Parameters<typeof agent>[0]) {
  const run = agent(replies);
  const terminals = await mountTerminals(run.glove, { store: new MemoryTerminalStore(), link: ({ token }) => `https://ada.example/t/${token}` });
  running.push(terminals);
  await run.glove.processRequest("Which bus?");
  return { ...run, terminals };
}

const written = `<terminal>\n${BUSES}</terminal>\n`;

every("Every host", {
  "The four examples under Formats read into the same structure": async () => {
    const { terminals } = host();
    const from = text.indexOf("\n## Formats\n");
    const formats = text.slice(from, text.indexOf("\n### XML\n", from));
    const documents = await Promise.all((["yaml", "json", "toml", "xml"] as const).map(async (format) => {
      const [, source] = new RegExp(`\`\`\`${format}\n([\\s\\S]*?)\`\`\``).exec(formats)!;
      const reply = await terminals.open({ text: source!, format });
      assert.ok(reply.ok, `${format} ${JSON.stringify(reply)}`);
      assert.deepEqual(reply.leftOut, [], format);
      return reply.terminal.document;
    }));
    const [tab] = documents[0]!.tabs!;
    assert.deepEqual([tab!.headline!.value, tab!.inputs![0]!.initial, tab!.buttons!.length], ["4.50", 2, 2]);
    for (const document of documents) assert.deepEqual(document, documents[0]);
  },

  "A marker opens a terminal only in its own agent's reply, however the text is cut up as it streams, and never in a code block, a tool result or reasoning": async () => {
    const run = await talking(
      { reasoning: written, text: `Like this:\n\`\`\`\n${written}\`\`\`\n`, calls: [call("look", {})] },
      { text: `Here:\n${written}` },
    );
    // The result of `look` holds a terminal too.
    assert.equal((await run.terminals.list()).length, 1);
  },

  "The raw description is never shown and never spoken": async () => {
    const run = await talking({ text: `Two buses:\n${written}Which one?` });
    assert.equal(run.text(), "Two buses:\nWhich one?");
  },

  "A document that can't work is refused with a place and a reason, and anything smaller is left out and reported": async () => {
    const { terminals } = host();
    const refused = await terminals.open({ text: "title: T\ntabs: [{label: A, buttons: [{id: a, label: A}, {id: b}]}]" });
    assert.ok(!refused.ok);
    assert.equal(describeProblems(refused.problems), "- tabs[0].buttons[1].label: Every button needs a label.");
    const smaller = await terminals.open({ text: "title: T\ntabs: [{label: A, icon: a-train, images: [{url: 'http://a.example/x.png'}]}]" });
    assert.ok(smaller.ok);
    assert.deepEqual(smaller.leftOut.map((one) => one.at), ["tabs[0].icon", "tabs[0].images[0]"]);
  },

  "Two taps at the same moment give one answer": async () => {
    const { terminals, woken } = host();
    const { id, revision } = await opened(terminals, BUSES);
    const replies = await Promise.all(["early", "late", "early"].map((tab) => terminals.act(id, request({ revision }, tap(tab, "pick")), jo)));
    assert.deepEqual(replies.map((reply) => reply.outcome).sort(), ["answered", "unchanged", "unchanged"]);
    await terminals.idle();
    assert.deepEqual([(await terminals.get(id))!.answers.length, woken.length], [1, 1]);
  },

  "The agent is woken once for each settled terminal, even when the host stops halfway": async () => {
    const store = new MemoryTerminalStore();
    let now = new Date("2026-12-26T09:00:00Z");
    // This one stops while it is waking the agent, before the agent heard of it.
    const first = host({ store, now: () => now, wake: () => new Promise(() => undefined) });
    const { id, revision } = await opened(first.terminals, BUSES);
    await first.terminals.act(id, request({ revision }, tap("early", "pick")), jo);
    first.terminals.stop();
    now = new Date("2026-12-26T09:05:00Z");
    const second = host({ store, now: () => now });
    await second.terminals.resume();
    await second.terminals.idle();
    const third = host({ store, now: () => now });
    await third.terminals.resume();
    await third.terminals.idle();
    assert.deepEqual([second.woken.length, third.woken.length], [1, 0]);
    assert.match(second.woken[0]!, /^The terminal "Which bus\?" \(trm_[\w-]+\) was answered by Jo, with a tap\./);
  },

  "The same key twice is carried out once": async () => {
    const { terminals } = host();
    const { id, revision } = await opened(terminals, yaml`
      title: Count
      state: {on: false}
      layers: [{id: one, buttons: [{id: flip, label: Flip, on_tap: [{op: toggle, key: on}]}]}]
    `);
    const once = request({ revision }, tap("one", "flip"));
    const replies = [await terminals.act(id, once, jo), await terminals.act(id, once, jo)];
    assert.deepEqual(replies.map((reply) => [reply.outcome, reply.terminal.state!.on]), [["done", true], ["done", true]]);
  },

  "A tap that answers or writes isn't carried out on something that has changed since the person saw it": async () => {
    const { terminals } = host();
    const { id, revision } = await opened(terminals, BUSES);
    await terminals.update(id, { document: { tabs: [{ id: "early", headline: { value: "KES 1,900" } }] } });
    assert.equal((await terminals.act(id, request({ revision }, tap("early", "pick")), jo)).outcome, "changed");
    assert.equal((await terminals.get(id))!.status, "open");
    // The other one is as they saw it.
    assert.equal((await terminals.act(id, request({ revision }, tap("late", "pick")), jo)).outcome, "answered");
  },

  "Opening a link changes nothing": async () => {
    const { terminals, store } = host();
    const { id, token } = await opened(terminals, BUSES);
    const before = await store.get(id);
    const handle = createTerminalHandler({ terminals, access: () => jo });
    for (const path of ["", "?button=pick", "/stream"]) {
      for (const accept of ["text/html", OBJECT_TYPE]) {
        const response = await handle(new Request(`https://ada.example/t/${token}${path}`, { headers: { accept }, signal: AbortSignal.timeout(50) }));
        assert.equal(response.status, 200);
        await response.body?.cancel();
      }
    }
    assert.equal((await handle(new Request(`https://ada.example/t/${token}/acts`))).status, 405);
    assert.deepEqual(await store.get(id), before);
  },

  "An answer counts as the owner's word only when the host knows the owner gave it": async () => {
    const { terminals, woken } = host();
    const { id, revision } = await opened(terminals, BUSES);
    const claimed = { ...request({ revision }, tap("early", "pick")), by: { id: "usr_81", outside: false } };
    const { terminal } = await terminals.act(id, claimed, { access: "full" });
    assert.deepEqual(terminal.answers[0]!.by, { outside: true });
    await terminals.idle();
    assert.match(woken[0]!, /someone else|outside|not the person/i);
  },

  "The value of a secret appears nowhere that the agent, the chat or a log can reach": async () => {
    const VALUE = "hunter2-4471";
    const seen: unknown[] = [];
    const vault: string[] = [];
    const { terminals, store, woken } = host({
      keepSecret: async (value) => `vault://item-${vault.push(value)}`,
      answered: (answered) => { seen.push(answered); }, changed: (terminal) => { seen.push(terminal); },
      actions: { has: () => true, run: async (made) => { seen.push(made); return { ok: true }; } },
    });
    const { id, revision } = await opened(terminals, yaml`
      title: Sign in to the bank
      tabs:
        - id: bank
          label: Bank
          inputs: [{id: password, kind: secret, label: Password}]
          buttons: [{id: go, label: Sign in, action: {tool: sign_in, input: {password: "{{$inputs.password}}"}}}]
    `);
    const reply = await terminals.act(id, request({ revision }, tap("bank", "go", { secrets: { password: VALUE } })), jo);
    await terminals.idle();
    assert.equal(reply.outcome, "answered");
    assert.deepEqual(vault, [VALUE]);
    const everything = JSON.stringify([reply, seen, woken, await store.get(id)]);
    assert.ok(everything.includes("vault://item-1"));
    assert.ok(!everything.includes(VALUE));
  },

  "Any full-screen terminal can be given as a card": async () => {
    const { terminals } = host();
    const { id } = await opened(terminals, LISBON);
    const { document, stack, state } = await terminals.read(id, { ...jo, card: true });
    assert.deepEqual([document.layers, document.background, stack, state], [undefined, undefined, undefined, undefined]);
    assert.deepEqual(document.tabs!.map((tab) => [tab.id, tab.list?.items?.length]), [["results", 2]]);
  },
});

/** The page of one terminal, as somebody's browser gets it. */
async function pageOf(source: string, change: (terminal: TerminalObject) => object = (terminal) => terminal, config: Partial<TerminalsConfig> = {}): Promise<string> {
  const { terminals } = host({ actions: { has: () => true }, ...config });
  const reply = await terminals.open({ text: source });
  assert.ok(reply.ok, JSON.stringify(reply));
  return createTerminalPage()({ terminal: change(await terminals.read(reply.terminal.id, { ...jo, card: true })) as TerminalObject, nonce: "n" });
}

// The client of this package is its web page, with the functions a client of one's own is made with.
every("Every client", {
  "It ignores fields it doesn't know": async () => {
    const page = await pageOf(BUSES);
    const more = await pageOf(BUSES, (terminal) => ({ ...terminal, mood: "good", document: { ...terminal.document, sparkle: 3, tabs: terminal.document.tabs!.map((tab) => ({ ...tab, aura: { a: 1 } })) } }));
    const plain = (html: string) => html.replace(/t\/[\w-]+/g, "t/token").replace(/<time.*?<\/time>/g, "");
    assert.equal(plain(more), plain(page));
  },

  "A draft can't be pressed": () => {
    const draft = drawDraft(`${BUSES.replace("value: KQ-0630}", "value: KQ-0630, action: {tool: book, input: {bus: 1}}}")}`, "yaml")!;
    // It has no links to press with, and says nothing of what pressing would do.
    assert.deepEqual(Object.keys(draft).sort(), ["prompt", "tabs", "title"]);
    assert.doesNotMatch(JSON.stringify(draft), /"action"|"does"/);
  },

  "It sends what the person did, and shows what the host says came of it": async () => {
    // What a tap does is worked out by the same function here and there, and the host's result is what stays.
    const { terminals } = host();
    const { id, revision } = await opened(terminals, LISBON);
    const { document, state, rows, stack } = await terminals.read(id, jo);
    const here = runOperations(document.layers![0]!.list!.on_tap!, { state: { ...state, selected: "l2" }, stack: stack! }, (now) => scopeOf({ state: now, rows }));
    const { terminal } = await terminals.act(id, request({ revision }, { act: "tap", tab: "results", item: "l2" }), jo);
    assert.deepEqual([here.state, here.stack], [terminal.state, terminal.stack]);
  },

  "A late or repeated tap shows the terminal as it stands, not an error": async () => {
    const { terminals } = host();
    const { id, revision } = await opened(terminals, BUSES);
    await terminals.act(id, request({ revision }, tap("early", "pick")), jo);
    const { outcome, terminal } = await terminals.act(id, request({ revision }, tap("late", "pick")), jo);
    const page = await createTerminalPage()({ terminal, nonce: "n" });
    assert.equal(outcome, "unchanged");
    assert.match(page, /Pick this one/);
    assert.match(page, /Jo/);
  },

  "A button with an action shows the host's sentence, and one with a `confirm` takes two taps": async () => {
    const page = await pageOf(yaml`
      title: Delete it?
      tabs: [{id: a, label: A, buttons: [{id: go, label: Clean up, confirm: Delete all 12 files?, action: {tool: delete_files, input: {count: 12}}}]}]
    `, undefined, { describeAction: ({ input }) => `Deletes ${String(input!.count)} files for good.` });
    assert.match(page, /Deletes 12 files for good\./);
    // The second step is in the page, and hidden until the first tap.
    assert.match(page, /<[^>]+ hidden[^>]*>(?:(?!hidden).)*Delete all 12 files\?/s);
  },

  "It runs no code or HTML from a document, and opens only `https` links": async () => {
    const page = await pageOf(yaml`
      title: "<script>alert(1)</script>"
      tabs:
        - label: "<img src=x onerror=alert(2)>"
          content: "<b onclick='alert(3)'>x</b> [a](javascript:alert(4)) [b](http://b.example) [c](https://c.example/)"
          facts: [{name: Page, value: "javascript:alert(5)", kind: link}]
          source: {url: "data:text/html,alert(6)", name: Data}
    `);
    assert.doesNotMatch(page, /<script>alert|<img src=x|<b onclick/);
    assert.deepEqual([...page.matchAll(/href="([^"]*)"/g)].map(([, href]) => href), ["https://c.example/"]);
  },
});

describe("the checklist", () => {
  it("has a test for every line, under the line's own words", () => {
    for (const [part, names] of tested) assert.deepEqual(names, lines(part), part);
    assert.equal([...tested.values()].flat().length, text.match(/^- \[ \] /gm)!.length);
  });
});

describe("the examples of the document", () => {
  const blocks = [...text.matchAll(/```(yaml|text|json)\n([\s\S]*?)```/g)].map((block) => ({ format: block[1]!, source: block[2]! }));
  const yamls = blocks.filter(({ format }) => format === "yaml").map(({ source }) => source);
  const example = (start: string) => {
    const found = yamls.filter((source) => source.startsWith(start));
    assert.ok(found.length, start);
    return found[0]!;
  };

  it("all open", async () => {
    const { terminals } = host({ templates: [parse(example("template: invoice"))], ...withShop() });
    let count = 0;
    for (const source of yamls) {
      // A change of a terminal and a template are not terminals.
      if (source.startsWith("prompt:") || source.startsWith("template:")) continue;
      const reply = await terminals.open({ text: source });
      assert.ok(reply.ok, `${source}\n${JSON.stringify(reply)}`);
      assert.deepEqual(reply.leftOut, [], source);
      count++;
    }
    assert.ok(count >= 4, String(count));
  });

  it("the change of an open terminal works on the one it is about", async () => {
    const { terminals } = host();
    const { id } = await opened(terminals, example("title: Which bus?"));
    const reply = await terminals.update(id, { text: example("prompt: The 8:00 bus is full.") });
    assert.ok(reply.ok);
    assert.deepEqual(reply.terminal.document.tabs!.map(({ id: tab, summary }) => [tab, summary]), [["early", "Direct, 4h 15m, 3 seats left"]]);
  });

  it("those of a reply open from the agent's text, and nothing of them is left in it", async () => {
    const replies = blocks.filter(({ format, source }) => format === "text" && source.includes("<terminal")).map(({ source }) => source);
    assert.equal(replies.length, 2);
    const run = agent([{ text: replies[0] }, { text: replies[1] }]);
    const templates = [parse(example("template: invoice"))];
    const terminals = await mountTerminals(run.glove, { store: new MemoryTerminalStore(), link: () => "https://ada.example/t/x", templates });
    running.push(terminals);
    await run.glove.processRequest("Go");
    await run.glove.processRequest("And the invoice");
    assert.deepEqual((await terminals.list()).map((terminal) => terminal.template ?? "").sort(), ["", "invoice"]);
    assert.doesNotMatch(run.text(), /terminal|label/);
  });

  it("the objects have the fields the types have", () => {
    const objects = blocks.filter(({ format }) => format === "json").map(({ source }) => JSON.parse(source) as DataFields);
    const answer = objects.find((one) => "via" in one)! as unknown as StoredTerminal["answers"][number];
    assert.deepEqual(Object.keys(answer).sort(), ["action", "at", "button", "by", "inputs", "label", "tab", "value", "via"]);
    const object = objects.find((one) => "links" in one)! as unknown as TerminalObject;
    assert.deepEqual(Object.keys(object).sort(), ["access", "agent", "answers", "document", "expires_at", "id", "links", "revision", "status", "url", "version"]);
    assert.ok(!isBlank(object.links.acts));
  });
});

/** The cache of the protocol, as far as opening a terminal asks for it. */
function withShop(): Pick<TerminalsConfig, "caches"> {
  return {
    caches: {
      definition: async (cache) => cache === "shop" ? { tables: { invoices: {} }, queries: { unpaid: {} } } : undefined,
      query: async () => ({ ok: true, rows: [{ id: "INV-204", customer: "Amina", total: "KES 4200", due: "2026-12-30" }] }),
      write: async () => ({ ok: true }),
      watch: () => () => undefined,
    },
  };
}
