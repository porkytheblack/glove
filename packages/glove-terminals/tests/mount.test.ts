import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MemoryStore, ToolPermissionDeferred, type GloveFoldArgs, type ToolCallContext } from "glove-core";
import type { DataFields } from "../src/document";
import { terminalGuide } from "../src/guide";
import { mountTerminals, type MountTerminalsConfig } from "../src/mount";
import { MemoryTemplateStore, MemoryTerminalStore } from "../src/store";
import type { StoredTerminal } from "../src/terminal";
import { agent, call, look, type AgentOptions, type Step } from "./agent";
import { BUSES, LISBON, stranger, yaml } from "./helpers";
import { press, tap } from "./service";

interface Paid { input: DataFields; call: ToolCallContext }

/** A tool that needs the owner's permission, and one that needs none. */
function till({ fails = false } = {}) {
  const paid: Paid[] = [];
  const noted: unknown[] = [];
  const tools: GloveFoldArgs<any>[] = [look, {
    name: "pay_invoice", description: "Pay an invoice", jsonSchema: { type: "object" }, requiresPermission: true,
    async do(input, _display, _glove, _signal, _selection, made) {
      paid.push({ input, call: made! });
      if (fails) throw new Error("The bank said no");
      return { status: "success", data: "Payment 88 made" };
    },
  }, {
    name: "note_down", description: "Write a note", jsonSchema: { type: "object" },
    async do(input) { noted.push(input); return { status: "success", data: { kept: true } }; },
  }];
  return { paid, noted, tools };
}

async function mounted(steps: Step[], config: Partial<MountTerminalsConfig> = {}, options: AgentOptions = {}) {
  const run = agent(steps, options);
  const lines: Array<string | undefined> = [];
  const store = config.store ?? new MemoryTerminalStore();
  const terminals = await mountTerminals(run.glove, {
    store,
    link: ({ token }) => `https://ada.example/t/${token}`,
    answered: ({ line }) => { lines.push(line); },
    failed: (error, doing) => { run.errors.push(`${doing}: ${error instanceof Error ? error.message : String(error)}`); },
    ...config,
  });
  const open = async (text: string): Promise<StoredTerminal> => {
    const reply = await terminals.open({ text });
    assert.ok(reply.ok, JSON.stringify(reply));
    return reply.terminal;
  };
  return { ...run, terminals, terminalStore: store, lines, open };
}

const INVOICE = yaml`
  title: Pay invoice INV-204?
  tabs:
    - id: invoice
      label: Studio Baraka
      inputs:
        - {id: note, kind: text, label: Note}
      buttons:
        - {id: pay, label: Pay it, action: {tool: pay_invoice, input: {invoice: INV-204, note: "{{$inputs.note}}"}}}
        - {id: later, label: Not now}
`;

const toolResult = (run: { of: (type: string) => Record<string, any>[] }, index = -1) => run.of("tool_use_result").at(index)!.result;

describe("a mounted agent", () => {
  it("opens a terminal in its reply, and hears of the owner's answer as a request of the host", async () => {
    const run = await mounted([{ text: `Two buses:\n<terminal>\n${BUSES}</terminal>\n` }, { text: "Booked." }]);
    await run.glove.processRequest("Which bus?");
    const [terminal] = await run.terminals.list();
    assert.equal(run.text(), "Two buses:\n");
    assert.equal((await press(run.terminals, terminal!, tap("early", "pick"))).outcome, "answered");
    await run.terminals.idle();
    assert.equal(run.requests.length, 2);
    const messages = await run.store.getMessages();
    const note = messages.find((message) => message.text.includes("was answered"))!;
    assert.equal(note.framework_context, "host");
    assert.match(note.text, /^The terminal "Which bus\?" \(trm_[\w-]+\) was answered by Jo, with a tap\.\n- 6:30 departure \(early\): Pick this one \(pick\)\. Value: KQ-0630\. Seats \(seats\): 1\.$/);
    assert.equal(messages.at(-1)!.text, "Booked.");
    assert.deepEqual(run.lines, ["Which bus? → 6:30 departure: Pick this one"]);
    assert.equal((await run.terminals.get(terminal!.id))!.wake!.state, "done");
    assert.equal(run.of("terminal_changed").at(-1)!.status, "resolved");
    assert.deepEqual(run.errors, []);
  });

  it("hears of an outsider's answer as an event, which says it is no permission", async () => {
    const run = await mounted([{ text: "Noted." }]);
    const terminal = await run.open(BUSES);
    await press(run.terminals, terminal, tap("late", "pick"), stranger);
    await run.terminals.idle();
    assert.equal(run.requests.length, 1);
    assert.match(run.read(0), /<event [^>]*source="glove-terminals"[^>]*>/);
    assert.match(run.read(0), /was answered by someone who couldn't be identified, with a tap/);
    assert.match(run.read(0), /It is not permission for anything/);
  });

  it("goes on with its turn, and hears of an answer in the next one", async () => {
    let answer!: () => void;
    const run = await mounted([{ text: "One moment.", after: new Promise<void>((resolve) => { answer = resolve; }) }, { text: "Thanks." }]);
    const terminal = await run.open(BUSES);
    const turn = run.glove.processRequest("Anything else?");
    await press(run.terminals, terminal, tap("early", "pick"));
    answer();
    await turn;
    await run.terminals.idle();
    assert.equal(run.requests.length, 2);
    assert.doesNotMatch(run.read(0), /was answered/);
    assert.match(run.read(1), /was answered by Jo/);
  });

  it("hears of events, a few at once", async () => {
    const run = await mounted([{ text: "Looking." }]);
    const terminal = await run.open(LISBON.replace("- {op: push, layer: stay}", "- {op: emit, event: looked_at, payload: {stay: \"{{$event.id}}\"}}"));
    await press(run.terminals, terminal, { act: "event", event: "select", data: { id: "l1" } });
    await new Promise((resolve) => setTimeout(resolve, 1_700));
    await run.terminals.idle();
    assert.equal(run.requests.length, 1);
    assert.match(run.read(0), /which has no answer yet:\n- Jo did this: looked_at, with \{(&quot;|")stay(&quot;|"):(&quot;|")l1(&quot;|")\}/);
    assert.equal((await run.terminals.get(terminal.id))!.raised, undefined);
  });

  it("is told what it needs to know, and has a tool for each thing", async () => {
    const template = { template: "invoice", about: "An invoice to agree to", data: { type: "object", properties: { number: { type: "string" } } }, document: { title: "{{$data.number}}", tabs: [{ label: "A" }] } };
    const run = await mounted([{ text: "Hi" }], { templates: [template], icons: { has: () => true, find: async () => [] } });
    await run.glove.processRequest("Hi");
    assert.match(run.prompt(), /^# Terminals\n/);
    assert.match(run.prompt(), /\n\nYou help\.$/);
    assert.deepEqual(run.offered().filter((name) => name.startsWith("glove_terminal_")), [
      "glove_terminal_open", "glove_terminal_invoice", "glove_terminal_update", "glove_terminal_check", "glove_terminal_answer", "glove_terminal_icons",
    ]);
    run.terminals.unmount();
    assert.equal(run.glove.getSystemPrompt(), "You help.");
    assert.deepEqual(run.glove.tools.filter((tool) => tool.name.startsWith("glove_terminal_")), []);
  });

  it("leaves the system prompt alone when it is told to, and the host puts the guide where it wants it", async () => {
    const run = await mounted([{ text: "Hi" }], { prime: false });
    assert.equal(run.glove.getSystemPrompt(), "You help.");
    assert.ok(run.glove.tools.some((tool) => tool.name === "glove_terminal_open"));
    run.glove.setSystemPrompt(`You help.\n\n${terminalGuide()}`);
    await run.glove.processRequest("Hi");
    assert.match(run.prompt(), /^You help\.\n\n# Terminals\n/);
    run.terminals.unmount();
    assert.match(run.glove.getSystemPrompt(), /^You help\.\n\n# Terminals\n/);
  });

  it("isn't given the tools its host withholds", async () => {
    const savedTemplates = new MemoryTemplateStore();
    const run = await mounted([], { savedTemplates, withhold: (tool) => tool === "glove_terminal_save" || tool === "glove_terminal_answer" });
    const names = () => run.glove.tools.map((tool) => tool.name).filter((name) => name.startsWith("glove_terminal_"));
    assert.deepEqual(names(), ["glove_terminal_open", "glove_terminal_update", "glove_terminal_check"]);
    run.terminals.unmount();
    assert.deepEqual(names(), []);
  });

  it("reaches only the terminals its host lets it", async () => {
    const steps: Step[] = [];
    const run = await mounted(steps, { reaches: ({ meta }) => meta?.conversation === "one" });
    const [mine, others] = await Promise.all(["one", "two"].map(async (conversation) => {
      const reply = await run.terminals.open({ text: BUSES }, { meta: { conversation } });
      assert.ok(reply.ok);
      return reply.terminal;
    }));
    steps.push(
      { calls: [call("glove_terminal_check", {})] },
      { calls: [call("glove_terminal_check", { terminal: others!.id })] },
      { calls: [call("glove_terminal_answer", { terminal: others!.id, button: "pick" })] },
      { text: "Done." },
    );
    await run.glove.processRequest("What is open?");
    const [listed, read, answered] = run.of("tool_use_result").map(({ result }) => result);
    assert.deepEqual(listed.data.terminals.map(({ id }: { id: string }) => id), [mine!.id]);
    assert.match(read.message, /^You have no terminal/);
    assert.match(answered.message, /^You have no terminal/);
    assert.equal((await run.terminals.get(others!.id))!.answers.length, 0);
  });

  it("that nobody reads as text gets no markers", async () => {
    const written = `<terminal>\n${BUSES}</terminal>\n`;
    const run = await mounted([{ text: written }], { inReplies: false });
    await run.glove.processRequest("Hi");
    assert.equal(run.text(), written);
    assert.doesNotMatch(run.prompt(), /<\/terminal>/);
    assert.deepEqual(await run.terminals.list(), []);
  });
});

describe("the action of a button", () => {
  it("runs once, with the owner's tap as its permission, and then the agent is told", async () => {
    const { tools, paid } = till();
    const run = await mounted([{ text: "Paid." }], {}, { tools });
    const terminal = await run.open(INVOICE);
    await Promise.all(Array.from({ length: 8 }, () => press(run.terminals, terminal, tap("invoice", "pay", { inputs: { note: "Thanks" } }))));
    await run.terminals.idle();
    assert.deepEqual(paid.map((one) => one.input), [{ invoice: "INV-204", note: "Thanks" }]);
    assert.deepEqual(paid[0]!.call.actor!.authority, { kind: "person", id: "usr_81" });
    assert.deepEqual(run.asked, []);
    assert.match(run.read(0), /The button's action, pay_invoice, has run: Payment 88 made\. Do not run it again\./);
    // One tap is not a permission for the next time.
    assert.equal(await run.store.getPermission("pay_invoice", paid[0]!.input), "unset");
  });

  it("isn't tried again when it fails, and the answer stands", async () => {
    const { tools, paid } = till({ fails: true });
    const run = await mounted([{ text: "Oh." }], {}, { tools });
    const terminal = await run.open(INVOICE);
    await press(run.terminals, terminal, tap("invoice", "pay"));
    await run.terminals.idle();
    assert.equal(paid.length, 1);
    assert.match(run.read(0), /action, pay_invoice, failed: .*The bank said no.* The answer stands\./);
  });

  it("doesn't run for somebody else when it needs the owner's permission, even a standing one", async () => {
    const { tools, paid, noted } = till();
    const run = await mounted([{ text: "I'll ask." }, { text: "Fine." }], {}, { tools });
    await run.store.setPermission("pay_invoice", "granted", { invoice: "INV-204" });
    await press(run.terminals, await run.open(INVOICE), tap("invoice", "pay"), stranger);
    await run.terminals.idle();
    assert.deepEqual(paid, []);
    assert.deepEqual(run.asked, []);
    assert.match(run.read(0), /action, pay_invoice, failed: pay_invoice needs the permission of the person the agent works for, and somebody else pressed the button\./);
    // One that needs none is as open to them as it is to the agent.
    await press(run.terminals, await run.open(INVOICE.replace("pay_invoice", "note_down")), tap("invoice", "pay"), stranger);
    await run.terminals.idle();
    assert.deepEqual(noted, [{ invoice: "INV-204" }]);
  });

  it("fails when an answer in words needs a permission that is decided later", async () => {
    const { tools, paid } = till();
    const steps: Step[] = [];
    const run = await mounted(steps, {}, { tools, allows() { throw new ToolPermissionDeferred("Decided later"); } });
    const terminal = await run.open(INVOICE);
    steps.push({ calls: [call("glove_terminal_answer", { terminal: terminal.id, button: "pay" })] }, { text: "It waits for you." });
    await run.glove.processRequest("Pay it");
    await run.terminals.idle();
    assert.deepEqual(paid, []);
    assert.deepEqual(run.asked, ["pay_invoice"]);
    assert.match(JSON.stringify(toolResult(run)), /action, pay_invoice, failed: It needs a permission that hasn't been given yet, so it was not run\./);
    assert.deepEqual([(await run.terminals.get(terminal.id))!.status, run.errors], ["resolved", []]);
  });

  it("hears that the work it belongs to is stopped, and nobody knows then how it ended", async () => {
    const work = new AbortController();
    const heard: boolean[] = [];
    const run = await mounted([], { signal: work.signal }, { tools: [{
      name: "pay_invoice", description: "Pay an invoice", jsonSchema: { type: "object" },
      async do(_input, _display, _glove, signal) {
        work.abort();
        heard.push(signal!.aborted);
        return { status: "success", data: "Payment 88 made" };
      },
    }] });
    const terminal = await run.open(INVOICE);
    await press(run.terminals, terminal, tap("invoice", "pay"));
    await run.terminals.idle();
    assert.deepEqual([heard, (await run.terminalStore.get(terminal.id))!.answers[0]!.action!.state, run.errors], [[true], "unknown", []]);
  });

  it("is refused when it is written if there is no such tool", async () => {
    const run = await mounted([]);
    const reply = await run.terminals.open({ text: INVOICE });
    assert.ok(!reply.ok);
    assert.match(reply.problems[0]!.at, /action/);
  });
});

describe("a turn that somebody outside has a part in", () => {
  const PAY = call("pay_invoice", { invoice: "INV-9" });

  it("isn't covered by what the owner allowed before, and the next one is", async () => {
    const { tools, paid } = till();
    let allow = false;
    const run = await mounted([{ calls: [PAY] }, { text: "No." }, { calls: [PAY] }, { text: "Yes." }, { calls: [PAY] }, { text: "Done." }], {}, { tools, allows: () => allow });
    await run.store.setPermission("pay_invoice", "granted", PAY.input_args);
    await press(run.terminals, await run.open(BUSES), tap("early", "pick"), stranger);
    await run.terminals.idle();
    assert.deepEqual(run.asked, ["pay_invoice"]);
    assert.deepEqual(paid, []);
    assert.match(run.read(1), /an answer from someone else is part of this turn/);
    assert.equal(run.of("tool_use_refused")[0]!.reason, "guard");

    allow = true;
    await press(run.terminals, await run.open(BUSES), tap("early", "pick"), stranger);
    await run.terminals.idle();
    assert.equal(run.asked.length, 2);
    assert.equal(paid.length, 1);

    await run.glove.processRequest("Pay it");
    assert.equal(run.asked.length, 2);
    assert.equal(paid.length, 2);
  });

  it("asks the owner once about each call to a tool that asks every time", async () => {
    const { tools, paid } = till();
    const everyTime = tools.map((tool) => ({ ...tool, rememberPermission: false }));
    const run = await mounted([{ calls: [PAY] }, { text: "Paid." }, { calls: [PAY] }, { text: "Done." }], {}, { tools: everyTime, allows: () => true });
    await press(run.terminals, await run.open(BUSES), tap("early", "pick"), stranger);
    await run.terminals.idle();
    assert.deepEqual([run.asked.length, paid.length], [1, 1]);

    // The owner's answer came late. It was about this call.
    await run.store.setPermission("pay_invoice", "granted", PAY.input_args);
    await press(run.terminals, await run.open(BUSES), tap("early", "pick"), stranger);
    await run.terminals.idle();
    assert.deepEqual([run.asked.length, paid.length], [1, 2]);
  });

  it("starts where their answer joins it", async () => {
    const { tools, paid } = till();
    let looked!: () => void;
    const slow: GloveFoldArgs<any> = { name: "slow", description: "Slow", jsonSchema: { type: "object" }, async do() { await new Promise<void>((resolve) => { looked = resolve; }); return { status: "success", data: "ok" }; } };
    const run = await mounted([{ calls: [PAY, call("slow", {})] }, { calls: [{ ...PAY, id: "2" }] }, { text: "Done." }], {}, { tools: [...tools, slow], allows: () => false });
    await run.store.setPermission("pay_invoice", "granted", PAY.input_args);
    const terminal = await run.open(BUSES);
    const turn = run.glove.processRequest("Pay it, and look");
    while (!looked) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(paid.length, 1);
    await press(run.terminals, terminal, tap("early", "pick"), stranger);
    await new Promise((resolve) => setTimeout(resolve, 20));
    looked();
    await turn;
    await run.terminals.idle();
    assert.match(run.read(1), /was answered by someone who couldn't be identified/);
    assert.equal(paid.length, 1);
    assert.deepEqual(run.asked, ["pay_invoice"]);
    assert.equal(run.requests.length, 3);
  });

  it("doesn't get in the way of a button the owner presses meanwhile", async () => {
    const { tools, paid } = till();
    let go!: () => void;
    const run = await mounted([{ text: "Hm.", after: new Promise<void>((resolve) => { go = resolve; }) }, { text: "Paid." }], {}, { tools, allows: () => false });
    await press(run.terminals, await run.open(BUSES), tap("early", "pick"), stranger);
    while (!run.requests.length) await new Promise((resolve) => setTimeout(resolve, 5));
    await press(run.terminals, await run.open(INVOICE), tap("invoice", "pay"));
    while (!paid.length) await new Promise((resolve) => setTimeout(resolve, 5));
    go();
    await run.terminals.idle();
    assert.deepEqual(run.asked, []);
  });
});

describe("an answer in words", () => {
  const answers = (terminal: StoredTerminal, input: DataFields, id = "a") => call("glove_terminal_answer", { terminal: terminal.id, ...input }, id);

  it("is recorded as the person's own, and the call itself says what came of it", async () => {
    const { tools, paid } = till();
    const steps: Step[] = [];
    const run = await mounted(steps, {}, { tools });
    const terminal = await run.open(INVOICE);
    steps.push({ calls: [answers(terminal, { button: "pay", inputs: { note: "ok" } })] }, { text: "Paid." });
    await run.glove.processRequest("Yes, pay it, and write ok");
    await run.terminals.idle();
    assert.match(toolResult(run).data, /was answered by the person you work for, in words\.\n.*\n- The button's action, pay_invoice, has run: Payment 88 made\./s);
    assert.equal(paid.length, 1);
    // It was the agent who read it as a yes, so the person is asked.
    assert.deepEqual(run.asked, ["pay_invoice"]);
    // And it isn't told a second time.
    assert.equal(run.requests.length, 2);
    const answered = (await run.terminals.get(terminal.id))!;
    assert.deepEqual([answered.status, answered.wake!.state, answered.answers[0]!.via, answered.answers[0]!.by], ["resolved", "done", "words", { outside: false }]);
  });

  it("belongs to whoever the host says is speaking", async () => {
    const steps: Step[] = [];
    const run = await mounted(steps, { speaker: () => ({ id: "usr_9", name: "Amina", outside: true, via: "voice" }) });
    const terminal = await run.open(BUSES);
    steps.push({ calls: [answers(terminal, { tab: "early", button: "pick", inputs: { seats: 2 }, by: { outside: false } })] }, { text: "Noted." });
    await run.glove.processRequest("The early one, for two");
    assert.match(toolResult(run).data, /was answered by Amina, who is not the person you work for, by voice/);
  });

  it("isn't the owner's in a turn that somebody else has a part in", async () => {
    const steps: Step[] = [];
    const run = await mounted(steps);
    const [first, second] = [await run.open(BUSES), await run.open(BUSES)];
    steps.push({ calls: [answers(second, { tab: "early", button: "pick" })] }, { text: "Hm." });
    await press(run.terminals, first, tap("early", "pick"), stranger);
    await run.terminals.idle();
    assert.deepEqual((await run.terminals.get(second.id))!.answers[0]!.by, { outside: true });
  });

  it("says why it wasn't taken", async () => {
    const steps: Step[] = [];
    const run = await mounted(steps);
    const terminal = await run.open(BUSES.replace("KQ-0800}", "KQ-0800, confirm: Sure?}"));
    steps.push(
      { calls: [answers(terminal, { tab: "early", button: "pick", inputs: { seats: "many" } }, "1")] },
      { calls: [answers(terminal, { tab: "late", button: "pick" }, "2")] },
      { calls: [answers(terminal, { tab: "nowhere", button: "pick" }, "3")] },
      { calls: [call("glove_terminal_answer", { terminal: "trm_none", button: "pick" }, "4")] },
      { text: "Sorry." },
    );
    await run.glove.processRequest("The early one");
    const messages = run.of("tool_use_result").map((one) => one.result.message as string);
    assert.match(messages[0]!, /^Nothing was recorded\. What is wrong:\n- seats: /);
    assert.match(messages[1]!, /needs the person's own tap\. Ask them to press it at https:\/\/ada\.example\/t\//);
    assert.match(messages[2]!, /^Nothing was recorded: that tab has its answer already, or it has no such button now\.$/);
    assert.match(messages[3]!, /^You have no terminal "trm_none"\./);
  });

  it("names what a terminal still waits for", async () => {
    const steps: Step[] = [];
    const run = await mounted(steps);
    const terminal = await run.open(yaml`
      title: Two things
      mode: multi
      tabs:
        - {id: a, label: A, buttons: [{id: ok, label: OK}]}
        - {id: b, label: B, buttons: [{id: ok, label: OK}]}
    `);
    steps.push({ calls: [answers(terminal, { tab: "a", button: "ok" })] }, { text: "And B?" });
    await run.glove.processRequest("A is fine");
    assert.equal(toolResult(run).data, "The answer is recorded. The terminal still waits for: b.");
  });
});

describe("the tools", () => {
  /** What one call comes to. */
  async function use(run: Awaited<ReturnType<typeof mounted>>, name: string, input: DataFields) {
    return run.glove.runToolCall!({ name: `glove_terminal_${name}`, input });
  }

  it("open, change, read, list and close", async () => {
    const run = await mounted([]);
    const opened = await use(run, "open", { title: "Which bus?", tabs: [{ label: "Early", icon: "no-such-icon", buttons: [{ label: "Pick" }] }] });
    assert.equal(opened.status, "success");
    const [, id, url] = /Its id is (\S+) and its link is (\S+)\. You are told when it is answered\.\nLeft out:\n- tabs\[0\]\.icon: /.exec(opened.data as string)!;
    assert.deepEqual(run.of("terminal_opened"), [{ id, url }]);
    // The call says where the terminal is, for whoever draws the conversation later.
    assert.deepEqual(opened.renderData, { terminal: { id, url } });

    assert.match((await use(run, "update", { terminal: id!, change: { tabs: [{ id: "early", summary: "Direct" }] } })).data as string, /^The terminal "Which bus\?" \(trm_[\w-]+\) is changed/);
    assert.match((await use(run, "update", { terminal: id!, change: { tabs: null } })).message!, /^Nothing was changed\. What is wrong:\n- /);

    const read = (await use(run, "check", { terminal: id! })).data as DataFields;
    assert.deepEqual([read.id, read.status, read.url, read.answers], [id, "open", url, []]);
    assert.equal((read.document as any).tabs[0].summary, "Direct");
    assert.equal("token" in read, false);

    const listed = (await use(run, "check", {})).data as { terminals: DataFields[] };
    assert.deepEqual(listed.terminals.map((one) => [one.id, one.title, one.status]), [[id, "Which bus?", "open"]]);

    const closed = (await use(run, "check", { terminal: id!, close: true })).data as DataFields;
    assert.deepEqual([closed.closed, closed.status], [true, "cancelled"]);
    assert.equal(((await use(run, "check", { terminal: id!, close: true })).data as DataFields).closed, false);
    await run.terminals.idle();
    assert.equal(run.requests.length, 0);
  });

  it("say what is wrong with a description", async () => {
    const run = await mounted([]);
    const refused = await use(run, "open", { title: "Which?", tabs: [{ summary: "No label" }] });
    assert.equal(refused.status, "error");
    assert.match(refused.message!, /What is wrong:\n- tabs\[0\]\.label: .*\nPut it right and call this again\.$/s);
  });

  it("keep a terminal as a template with a tool of its own, here and after a restart", async () => {
    const savedTemplates = new MemoryTemplateStore();
    const run = await mounted([], { savedTemplates });
    const terminal = await run.open(BUSES);
    assert.match((await use(run, "save", { template: "buses", about: "Two buses", terminal: terminal.id })).data as string, /Open it with glove_terminal_buses\.$/);
    assert.equal((await use(run, "buses", {})).status, "success");

    const invoice = {
      template: "invoice", about: "An invoice to agree to", data: { type: "object", required: ["number"], properties: { number: { type: "string" } } },
      document: { title: "Invoice {{$data.number}}", tabs: [{ label: "Pay", buttons: [{ label: "OK" }] }] },
    };
    assert.equal((await use(run, "save", invoice)).status, "success");
    assert.match((await use(run, "invoice", { number: "7" })).data as string, /^The terminal "Invoice 7" is open/);
    assert.match((await use(run, "invoice", {})).message!, /number/);
    assert.match((await use(run, "save", { ...invoice, template: "open" })).message!, /^The template was not saved/);
    assert.match((await use(run, "save", { ...invoice, document: { title: "No tabs" } })).message!, /document/);

    const again = await mounted([{ text: "Hi" }], { savedTemplates });
    await again.glove.processRequest("Hi");
    assert.ok(again.offered().includes("glove_terminal_invoice"));
  });
});

describe("an agent whose process stopped", () => {
  const start = async (steps: Step[], from: { store?: MemoryStore; terminals?: MemoryTerminalStore } = {}) =>
    mounted(steps, from.terminals ? { store: from.terminals } : {}, from.store ? { store: from.store } : {});

  it("is told when it is back, if its turn had failed", async () => {
    const run = await start([{ fails: true }, { fails: true }, { fails: true }]);
    const terminal = await run.open(BUSES);
    await press(run.terminals, terminal, tap("early", "pick"));
    await run.terminals.idle();
    assert.match(run.errors[0]!, /^telling the agent of the terminal .*Overloaded/);
    assert.equal((await run.terminals.get(terminal.id))!.wake!.state, "pending");
    run.terminals.unmount();

    const back = await start([{ text: "Booked." }], { store: run.store, terminals: run.terminalStore as MemoryTerminalStore });
    await back.terminals.idle();
    assert.equal(back.requests.length, 1);
    assert.equal((await back.terminals.get(terminal.id))!.wake!.state, "done");
    back.terminals.unmount();
  });

  it("isn't told twice, if it had answered already", async () => {
    const run = await start([{ text: "Booked." }]);
    const terminal = await run.open(BUSES);
    await press(run.terminals, terminal, tap("early", "pick"));
    await run.terminals.idle();
    run.terminals.unmount();
    // It stopped after the turn and before it could write that down.
    const ended = (await run.terminalStore.get(terminal.id))!;
    await run.terminalStore.replace({ ...ended, revision: ended.revision + 1, wake: { ...ended.wake!, state: "waking" }, busy_until: "2020-01-01T00:00:00.000Z" }, ended.revision);

    const back = await start([{ text: "Again?" }], { store: run.store, terminals: run.terminalStore as MemoryTerminalStore });
    await back.terminals.idle();
    assert.equal(back.requests.length, 0);
    assert.equal((await back.terminals.get(terminal.id))!.wake!.state, "done");
    back.terminals.unmount();
  });
});

it("a Glove that lacks what terminals need says so", async () => {
  const { glove } = agent([]);
  const old = Object.create(glove, { runToolCall: { value: undefined } });
  await assert.rejects(mountTerminals(old, { store: new MemoryTerminalStore(), link: () => "" }), /newer glove-core/);
});
