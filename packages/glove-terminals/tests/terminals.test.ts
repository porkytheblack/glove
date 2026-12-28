import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import type { ActionResult } from "../src/host";
import { answerNote } from "../src/note";
import { MemoryTerminalStore } from "../src/store";
import type { ActionCall, StoredTerminal, TerminalPerson } from "../src/terminal";
import { UnknownTerminalError, type AgentTerminals } from "../src/terminals";
import { BUSES, LISBON, lineOf, owner, stranger, yaml } from "./helpers";
import { ShopCache, opened, press, request, service, tap } from "./service";

const running: AgentTerminals[] = [];
const start = (...args: Parameters<typeof service>) => {
  const started = service(...args);
  running.push(started.terminals);
  return started;
};
afterEach(() => { for (const terminals of running.splice(0)) terminals.stop(); });

const UNPAID = yaml`
  title: Unpaid invoices
  rows:
    unpaid: {cache: shop, query: unpaid}
  tabs:
    - label: Open
      id: open
      list:
        from: unpaid
        title: "{{$item.customer}}"
        value: "{{$item.total}}"
        buttons:
          - id: paid
            label: Mark paid
            on_tap:
              - op: write
                cache: shop
                write:
                  - {op: update, table: invoices, id: "{{$item.id}}", set: {state: paid}, if: {state: open}}
      buttons:
        - {id: done, label: Done}
`;

const PAY = yaml`
  title: Pay invoice 12?
  tabs:
    - id: pay
      label: Pay
      inputs:
        - {id: note, kind: text, label: Note}
      buttons:
        - {id: yes, label: Pay it, action: {tool: pay_invoice, input: {id: 12, note: "{{$inputs.note}}"}}}
        - {id: no, label: Not now}
`;

describe("opening", () => {
  it("gives an id, an unguessable link, three days, and what was left out", async () => {
    const { terminals } = start({ now: () => new Date("2026-12-26T09:00:00Z") });
    const reply = await terminals.open({ text: `${BUSES}\nexpires: soon\n` });
    assert.ok(reply.ok);
    const { terminal } = reply;
    assert.match(terminal.id, /^trm_[\w-]{12}$/);
    assert.match(terminal.token, /^[\w-]{24}$/);
    assert.equal(reply.url, `https://ada.example/t/${terminal.token}`);
    assert.equal(terminal.expires_at, "2026-12-29T09:00:00.000Z");
    assert.deepEqual(reply.leftOut.map((one) => one.at), ["expires"]);
    assert.equal((await terminals.find(terminal.token))?.terminal.id, terminal.id);
    assert.equal(await terminals.find(`${terminal.token.slice(0, -1)}!`), undefined);
  });

  it("is refused with the places that can't work, and stores nothing", async () => {
    const { terminals, store } = start();
    const reply = await terminals.open({ text: "title: T\ntabs: [{label: A, buttons: [{label: B, action: {tool: fly}}]}]" });
    assert.ok(!reply.ok);
    assert.deepEqual(reply.problems.map(lineOf), ['tabs[0].buttons[0].action.tool: You have no tool named "fly".']);
    assert.deepEqual(await store.list(), []);
  });

  it("belongs to one agent", async () => {
    const { store, terminals } = start();
    const terminal = await opened(terminals, BUSES);
    const other = start({ store, agent: "bob" });
    assert.equal(await other.terminals.find(terminal.token), undefined);
    assert.deepEqual(await other.terminals.list(), []);
    await assert.rejects(other.terminals.update(terminal.id, { text: "title: Mine" }), UnknownTerminalError);
    await assert.rejects(other.terminals.act(terminal.id, request(terminal, tap("early", "pick")), owner), UnknownTerminalError);
  });

  it("a link that was withdrawn leads nowhere", async () => {
    const { terminals } = start();
    const terminal = await opened(terminals, BUSES);
    assert.equal(await terminals.withdraw(terminal.id), true);
    assert.equal(await terminals.find(terminal.token), undefined);
    assert.equal((await terminals.get(terminal.id))?.status, "open");
  });
});

describe("answering", () => {
  it("records what was pressed, what was typed and who it was, and tells the agent once", async () => {
    const { terminals, woken, lines } = start();
    const terminal = await opened(terminals, BUSES);
    const reply = await press(terminals, terminal, tap("early", "pick", { inputs: { seats: 2, secret_field: "x" } }));
    assert.equal(reply.outcome, "answered");
    assert.equal(reply.terminal.status, "resolved");
    const [answer] = reply.terminal.answers;
    assert.deepEqual({ ...answer, at: "" }, {
      tab: "early", button: "pick", label: "Pick this one", value: "KQ-0630", inputs: { seats: 2 },
      by: { id: "usr_81", name: "Jo", outside: false }, via: "tap", at: "",
    });
    await terminals.idle();
    assert.deepEqual(woken, [`The terminal "Which bus?" (${terminal.id}) was answered by Jo, with a tap.\n- 6:30 departure (early): Pick this one (pick). Value: KQ-0630. Seats (seats): 2.`]);
    assert.deepEqual(lines, ["Which bus? → 6:30 departure: Pick this one"]);
    assert.equal((await terminals.get(terminal.id))?.wake?.state, "done");
  });

  it("counts once, however many press at the same moment", async () => {
    const { terminals, woken } = start();
    const terminal = await opened(terminals, BUSES);
    const replies = await Promise.all(Array.from({ length: 25 }, (_, index) =>
      press(terminals, terminal, tap(index % 2 ? "early" : "late", "pick"), { access: "full", by: { id: `usr_${index}`, outside: false } })));
    assert.equal(replies.filter((reply) => reply.outcome === "answered").length, 1);
    assert.equal(replies.filter((reply) => reply.outcome === "unchanged").length, 24);
    for (const reply of replies) assert.equal(reply.terminal.answers.length, 1);
    await terminals.idle();
    assert.equal(woken.length, 1);
  });

  it("the same request sent again gets the same reply", async () => {
    const { terminals, woken } = start();
    const terminal = await opened(terminals, BUSES);
    const once = request(terminal, tap("early", "pick"));
    const replies = await Promise.all([1, 2, 3].map(() => terminals.act(terminal.id, once, owner)));
    assert.deepEqual(replies.map((reply) => reply.outcome), ["answered", "answered", "answered"]);
    await terminals.idle();
    assert.equal((await terminals.act(terminal.id, once, owner)).outcome, "answered");
    assert.equal(woken.length, 1);
  });

  it("a value that can't be read is refused, with its input, and can be sent again", async () => {
    const { terminals } = start();
    const terminal = await opened(terminals, yaml`
      title: Book
      tabs:
        - id: a
          label: A
          inputs:
            - {id: seats, kind: number, label: Seats, required: true}
          buttons: [{id: go, label: Go}, {id: skip, label: Skip, skip_inputs: true}]
    `);
    const unread = await press(terminals, terminal, tap("a", "go", { inputs: { seats: "a few" } }));
    assert.equal(unread.outcome, "invalid");
    assert.deepEqual(unread.problems?.map((one) => one.input), ["seats"]);
    assert.equal((await press(terminals, terminal, tap("a", "go"))).outcome, "invalid");
    assert.equal(unread.terminal.status, "open");
    assert.equal((await press(terminals, terminal, tap("a", "skip"))).outcome, "answered");
  });

  it("with several answers, waits for every tab and wakes the agent once", async () => {
    const { terminals, woken } = start();
    const terminal = await opened(terminals, `${BUSES}mode: multi\n`);
    const first = await press(terminals, terminal, tap("early", "pick"));
    assert.deepEqual([first.outcome, first.terminal.status], ["answered", "open"]);
    assert.equal((await press(terminals, terminal, tap("early", "pick"))).outcome, "unchanged");
    await terminals.idle();
    assert.equal(woken.length, 0);
    const second = await press(terminals, terminal, tap("late", "pick"), stranger);
    assert.deepEqual([second.outcome, second.terminal.status], ["answered", "resolved"]);
    await terminals.idle();
    assert.equal(woken.length, 1);
    assert.match(woken[0]!, /Answered by Jo, with a tap\.[\s\S]*Answered by someone who couldn't be identified[\s\S]*not permission for anything/);
  });

  it("settles when the last tab without an answer goes away", async () => {
    const { terminals, woken } = start();
    const terminal = await opened(terminals, `${BUSES}mode: multi\n`);
    await press(terminals, terminal, tap("early", "pick"));
    const changed = await terminals.update(terminal.id, { text: "tabs: [{id: late, remove: true}]" });
    assert.ok(changed.ok);
    assert.equal(changed.terminal.status, "resolved");
    await terminals.idle();
    assert.equal(woken.length, 1);
  });

  it("isn't possible once it was closed or its time ran out, and neither tells the agent", async () => {
    let now = new Date("2026-12-26T09:00:00Z");
    const { terminals, woken } = start({ now: () => now });
    const [closed, late] = [await opened(terminals, BUSES), await opened(terminals, `${BUSES}expires: 90m\n`)];
    assert.equal(await terminals.close(closed.id), true);
    assert.equal(await terminals.close(closed.id), false);
    assert.equal((await press(terminals, closed, tap("early", "pick"))).outcome, "unchanged");
    now = new Date("2026-12-26T10:30:00Z");
    const reply = await press(terminals, late, tap("early", "pick"));
    assert.deepEqual([reply.outcome, reply.terminal.status], ["unchanged", "expired"]);
    assert.deepEqual((await terminals.list({ status: "open" })).map((one) => one.id), []);
    await terminals.idle();
    assert.deepEqual(woken, []);
  });

  it("in words, needs a tap where the person has to see something first", async () => {
    const { terminals } = start();
    const terminal = await opened(terminals, yaml`
      title: Delete it?
      tabs:
        - id: a
          label: A
          buttons:
            - {id: delete, label: Delete, confirm: This can't be undone.}
            - {id: keep, label: Keep}
    `);
    assert.equal((await terminals.answer(terminal.id, { button: "delete" }, owner)).outcome, "needs_tap");
    const kept = await terminals.answer(terminal.id, { button: "keep" }, owner, { via: "voice" });
    assert.equal(kept.outcome, "answered");
    assert.equal(kept.terminal.answers[0]!.via, "voice");
  });

  it("in words, holds what was said against what the agent saw", async () => {
    const { terminals } = start();
    const terminal = await opened(terminals, LISBON);
    const somebody = { access: "full" as const, by: { id: "usr_9", outside: false } };
    await press(terminals, terminal, { act: "event", event: "select", data: { id: "l2" } }, somebody);
    // The agent hasn't seen that somebody else chose a place.
    assert.equal((await terminals.answer(terminal.id, { tab: "stay", button: "reserve" }, owner)).outcome, "changed");
  });
});

describe("what changed since the person looked", () => {
  it("counts when the button shows or uses it, and only then", async () => {
    const { terminals } = start();
    const terminal = await opened(terminals, BUSES);
    await terminals.update(terminal.id, { text: 'tabs: [{id: early, headline: "KES 2,000"}]' });
    assert.equal((await press(terminals, terminal, tap("early", "pick"))).outcome, "changed");
    assert.equal((await press(terminals, terminal, tap("late", "pick"))).outcome, "answered");
  });

  it("lets a person go on after changes of their own", async () => {
    const { terminals } = start();
    const terminal = await opened(terminals, LISBON);
    const acts = request(terminal, { act: "event", event: "select", data: { id: "l1" } }, tap("stay", "reserve", { inputs: { guests: 3 } }));
    const reply = await terminals.act(terminal.id, acts, owner);
    assert.equal(reply.outcome, "answered");
    const [answer] = reply.terminal.answers;
    assert.equal(answer!.value, "l1");
    assert.deepEqual(answer!.inputs, { guests: 3 });
    const stored = (await terminals.get(terminal.id))!.answers[0]!;
    assert.deepEqual([stored.state!.guests, stored.state!.selected], [3, "l1"]);
  });

  it("an answered tab can't be changed any more", async () => {
    const { terminals } = start();
    const terminal = await opened(terminals, `${BUSES}mode: multi\n`);
    await press(terminals, terminal, tap("early", "pick"));
    const changed = await terminals.update(terminal.id, { text: "tabs: [{id: late, label: Later}, {id: early, label: Earlier}]" });
    assert.ok(!changed.ok);
    assert.deepEqual(changed.problems.map(lineOf), ['tabs[1]: The tab "early" has its answer, so it can\'t be changed.']);
  });
});

describe("changing a terminal", () => {
  it("merges by id, removes, clears and sets a path of the state", async () => {
    const { terminals } = start();
    const terminal = await opened(terminals, LISBON);
    const changed = await terminals.update(terminal.id, { text: yaml`
      state:
        listings.l2.price: €80
        guests: 4
      background: {props: {pin_label: "{{$item.name}}"}}
      layers:
        - {id: stay, when: null}
        - {id: extra, title: Extra}
    ` });
    assert.ok(changed.ok, JSON.stringify(changed));
    const { state, document, revision, stack } = changed.terminal;
    assert.equal(revision, 2);
    assert.deepEqual((state!.listings as Array<{ price: string }>).map((one) => one.price), ["€120", "€80"]);
    assert.equal(state!.guests, 4);
    assert.deepEqual(document.layers!.map((layer) => layer.id), ["results", "stay", "extra"]);
    assert.equal(document.layers![1]!.when, undefined);
    assert.equal(document.layers![1]!.title, "{{listings.@selected.name}}");
    assert.deepEqual(stack, ["results"]);
  });

  it("is refused whole when it can't work, and after the terminal ended", async () => {
    const { terminals } = start();
    const terminal = await opened(terminals, BUSES);
    assert.equal((await terminals.update(terminal.id, { text: "tabs: [{id: early, remove: true}, {id: late, remove: true}]" })).ok, false);
    assert.equal((await terminals.get(terminal.id))!.revision, 1);
    await press(terminals, terminal, tap("early", "pick"));
    const late = await terminals.update(terminal.id, { text: "title: Again" });
    assert.ok(!late.ok);
    assert.match(late.problems[0]!.problem, /has its answer/);
  });

  it("starts its time again only when it says so", async () => {
    let now = new Date("2026-12-26T09:00:00Z");
    const { terminals } = start({ now: () => now });
    const terminal = await opened(terminals, `${BUSES}expires: 2h\n`);
    now = new Date("2026-12-26T10:00:00Z");
    const same = await terminals.update(terminal.id, { text: "title: Bus" });
    assert.ok(same.ok);
    assert.equal(same.terminal.expires_at, "2026-12-26T11:00:00.000Z");
    const longer = await terminals.update(terminal.id, { text: "expires: 3h" });
    assert.ok(longer.ok);
    assert.equal(longer.terminal.expires_at, "2026-12-26T13:00:00.000Z");
  });
});

describe("the action of a button", () => {
  const calls = (run: (call: ActionCall) => Promise<ActionResult>) => ({ has: (name: string) => name === "pay_invoice", run });

  it("runs once with what was typed, and the agent hears how it went", async () => {
    const made: ActionCall[] = [];
    const { terminals, woken } = start({ actions: calls(async (call) => { made.push(call); return { ok: true, note: "Paid KES 1,200." }; }) });
    const terminal = await opened(terminals, PAY);
    const reply = await press(terminals, terminal, tap("pay", "yes", { inputs: { note: "thanks {{state}}" } }));
    assert.equal(reply.outcome, "answered");
    assert.equal(reply.terminal.answers[0]!.action?.state, "pending");
    assert.equal("call" in reply.terminal.answers[0]!, false);
    await terminals.idle();
    assert.deepEqual(made, [{ tool: "pay_invoice", input: { id: 12, note: "thanks {{state}}" } }]);
    assert.equal(woken.length, 1);
    assert.match(woken[0]!, /The button's action, pay_invoice, has run: Paid KES 1,200\. Do not run it again\./);
    assert.equal((await terminals.get(terminal.id))!.answers[0]!.action!.state, "done");
  });

  it("that fails is not tried again, and the answer stands", async () => {
    let tries = 0;
    const { terminals, woken } = start({ actions: calls(async () => { tries++; throw new Error("No connection"); }) });
    const terminal = await opened(terminals, PAY);
    await press(terminals, terminal, tap("pay", "yes"));
    await terminals.idle();
    assert.equal(tries, 1);
    assert.match(woken[0]!, /pay_invoice, failed: No connection\. The answer stands\./);
  });

  it("that was running when its process stopped is never run again", async () => {
    let now = new Date("2026-12-26T09:00:00Z");
    const store = new MemoryTerminalStore();
    let tries = 0;
    const first = start({ store, now: () => now, actions: calls(() => { tries++; return new Promise(() => undefined); }) });
    const terminal = await opened(first.terminals, PAY);
    await press(first.terminals, terminal, tap("pay", "yes"));
    await wait(20);
    assert.equal((await store.get(terminal.id))!.answers[0]!.action!.state, "running");
    first.terminals.stop();

    const second = start({ store, now: () => now, actions: calls(async () => { tries++; return { ok: true }; }) });
    await second.terminals.resume();
    await second.terminals.idle();
    // The first process may still be at it.
    assert.deepEqual(second.woken, []);
    now = new Date("2026-12-26T09:05:00Z");
    await second.terminals.resume();
    await second.terminals.idle();
    assert.equal(tries, 1);
    assert.match(second.woken[0]!, /it isn't known how it ended/);
  });
});

describe("two processes: one hears of the answers, the other has the agent's tools", () => {
  /** What the process with the tools leaves out. */
  const NO_TELLING = { wake: undefined, tell: undefined };
  const has = (name: string) => name === "pay_invoice";

  it("the calls are made by the second, and the first tells the agent", async () => {
    const store = new MemoryTerminalStore();
    let made = 0;
    const web = start({ store, actions: { has } });
    const run = start({ store, ...NO_TELLING, actions: { has, run: async () => { made++; return { ok: true, note: "Paid." }; } } });
    const terminal = await opened(run.terminals, PAY);
    await press(web.terminals, terminal, tap("pay", "yes"));
    await web.terminals.idle();
    assert.match(web.woken[0]!, /pay_invoice, has not run yet\. The host runs it\. Do not run it yourself\./);
    assert.equal(made, 0);
    const [called] = await Promise.all([run.terminals.makeCalls(terminal.id), run.terminals.makeCalls(terminal.id)]);
    assert.equal(made, 1);
    assert.match(answerNote(called!), /pay_invoice, has run: Paid\. Do not run it again\./);
    await run.terminals.makeCalls(terminal.id);
    await web.terminals.resume();
    await web.terminals.idle();
    assert.deepEqual([made, web.woken.length, run.woken.length], [1, 1, 0]);
    assert.equal(await run.terminals.makeCalls("trm_none"), undefined);
    await assert.rejects(web.terminals.makeCalls(terminal.id), /no `actions\.run` here/);
  });

  it("a call on a terminal that has tabs left is handed over, until it is made", async () => {
    const store = new MemoryTerminalStore();
    const handed: string[] = [];
    const web = start({ store, actions: { has, handOver: async ({ id }) => { handed.push(id); } } });
    const run = start({ store, ...NO_TELLING, actions: { has, run: async () => ({ ok: true }) } });
    const terminal = await opened(run.terminals, yaml`
      title: Two invoices
      mode: multi
      tabs:
        - {id: one, label: One, buttons: [{id: pay, label: Pay, action: {tool: pay_invoice, input: {id: 1}}}]}
        - {id: two, label: Two, buttons: [{id: skip, label: Skip}]}
    `);
    await press(web.terminals, terminal, tap("one", "pay"));
    await web.terminals.idle();
    assert.deepEqual([handed, web.woken], [[terminal.id], []]);
    // It may have been lost on the way, so a new process says it again.
    await web.terminals.resume();
    await web.terminals.idle();
    assert.equal(handed.length, 2);
    const called = await run.terminals.makeCalls(terminal.id);
    assert.deepEqual([called!.status, called!.answers[0]!.action!.state], ["open", "done"]);
    await web.terminals.resume();
    await press(web.terminals, called!, tap("two", "skip"));
    await web.terminals.idle();
    assert.equal(handed.length, 2);
    assert.match(web.woken[0]!, /pay_invoice, has run\./);
  });

  it("a call whose process stopped is given up once that process has been silent, and never made twice", async () => {
    let now = new Date("2026-12-26T09:00:00Z");
    const store = new MemoryTerminalStore();
    let tries = 0;
    const first = start({ store, ...NO_TELLING, now: () => now, actions: { has, run: () => { tries++; return new Promise(() => undefined); } } });
    const terminal = await opened(first.terminals, PAY);
    await press(first.terminals, terminal, tap("pay", "yes"));
    await wait(20);
    first.terminals.stop();
    const second = start({ store, ...NO_TELLING, now: () => now, actions: { has, run: async () => { tries++; return { ok: true }; } } });
    const calling = second.terminals.makeCalls(terminal.id);
    await wait(50);
    assert.equal((await store.get(terminal.id))!.answers[0]!.action!.state, "running");
    now = new Date("2026-12-26T09:05:00Z");
    assert.equal((await calling)!.answers[0]!.action!.state, "unknown");
    assert.equal(tries, 1);
  });

  describe("when the process with the calls is stopped", () => {
    const INVOICES = yaml`
      title: Three invoices
      mode: multi
      tabs:
        - {id: one, label: One, buttons: [{id: pay, label: Pay, action: {tool: pay_invoice, input: {id: 1}}}]}
        - {id: two, label: Two, buttons: [{id: pay, label: Pay, action: {tool: pay_invoice, input: {id: 2}}}]}
        - {id: three, label: Three, buttons: [{id: skip, label: Skip}]}
    `;

    /** Two invoices are to be paid. The first process is at the first of them, and the web and another process are there too. */
    async function paying(signal?: AbortSignal) {
      const store = new MemoryTerminalStore();
      const handed: string[] = [];
      const paid: unknown[] = [];
      const web = start({ store, actions: { has, handOver: async ({ id }) => { handed.push(id); } } });
      const first = start({
        store, ...NO_TELLING, ...(signal ? { signal } : {}),
        actions: { has, run: ({ input }, context) => new Promise((_, reject) => {
          paid.push(input.id);
          context.signal?.addEventListener("abort", () => { reject(new Error("Stopped.")); });
        }) },
      });
      const next = start({ store, ...NO_TELLING, actions: { has, run: async ({ input }) => { paid.push(input.id); return { ok: true }; } } });
      const terminal = await opened(web.terminals, INVOICES);
      const states = async () => (await store.get(terminal.id))!.answers.map(({ action }) => action?.state);
      await press(web.terminals, terminal, tap("one", "pay"));
      await press(web.terminals, (await store.get(terminal.id))!, tap("two", "pay"));
      const calling = first.terminals.makeCalls(terminal.id);
      await wait(20);
      await web.terminals.idle();
      assert.deepEqual([paid, await states()], [[1], ["running", "pending"]]);
      handed.length = 0;
      return { store, web, first, next, id: terminal.id, calling, states, handed, paid };
    }

    it("the call hears of it, and the next one isn't begun", async () => {
      const work = new AbortController();
      const { first, next, id, calling, states, paid } = await paying(work.signal);
      work.abort();
      assert.deepEqual((await calling)!.answers.map(({ action }) => action!.state), ["unknown", "pending"]);
      await first.terminals.idle();
      assert.deepEqual([await states(), paid], [["unknown", "pending"], [1]]);
      await next.terminals.makeCalls(id);
      assert.deepEqual([await states(), paid], [["unknown", "done"], [1, 2]]);
    });

    it("another one goes on at once when the host says that it is gone", async () => {
      const { store, web, first, next, id, states, handed, paid } = await paying();
      first.terminals.stop();
      await web.terminals.giveUpCalls(id);
      await web.terminals.idle();
      assert.deepEqual([await states(), handed], [["unknown", "pending"], [id]]);
      await next.terminals.makeCalls(id);
      assert.deepEqual([await states(), paid], [["unknown", "done"], [1, 2]]);
      const { revision } = (await store.get(id))!;
      await web.terminals.giveUpCalls(id);
      await web.terminals.giveUpCalls("trm_none");
      assert.equal((await store.get(id))!.revision, revision, "nothing is left to give up");
    });

    it("the agent hears what became of each of them", async () => {
      const { store, web, first, next, id } = await paying();
      first.terminals.stop();
      await web.terminals.giveUpCalls(id);
      await next.terminals.makeCalls(id);
      await press(web.terminals, (await store.get(id))!, tap("three", "skip"));
      await web.terminals.idle();
      assert.equal(web.woken.length, 1);
      assert.match(web.woken[0]!, /One .*pay_invoice, was started, and it isn't known how it ended\..*Two .*pay_invoice, has run\./s);
    });
  });

  it("an answer in words is told to the one who gave it, where nothing else would tell the agent", async () => {
    const store = new MemoryTerminalStore();
    const run = start({ store, ...NO_TELLING, actions: { has, run: async () => ({ ok: true, note: "Paid." }) } });
    const terminal = await opened(run.terminals, PAY);
    const said = await run.terminals.answer(terminal.id, { button: "yes" }, owner);
    assert.match(said.note!, /was answered by Jo, in words\.\n.*\n- The button's action, pay_invoice, has run: Paid\./);
    await run.terminals.idle();
    assert.equal((await store.get(terminal.id))!.wake!.state, "done");

    // Without anybody listening, it is left for the process that tells the agent.
    const other = await opened(run.terminals, PAY);
    await press(run.terminals, other, tap("pay", "no"));
    await run.terminals.idle();
    assert.deepEqual([(await store.get(other.id))!.wake!.state, run.errors], ["pending", []]);
    const web = start({ store });
    await web.terminals.resume();
    await web.terminals.idle();
    assert.equal(web.woken.length, 1);
  });

  it("an answer in words doesn't wait for ever when another process tells the agent first", async () => {
    const store = new MemoryTerminalStore();
    const run = start({ store, actions: { has, run: async () => ({ ok: true }) } });
    const terminal = await opened(run.terminals, PAY);
    const replace = store.replace.bind(store);
    store.replace = async (next, revision) => {
      const done = await replace(next, revision);
      // The other process is faster than this one, each time the terminal settles.
      if (done && next.wake?.state === "pending") {
        await replace({ ...next, revision: next.revision + 1, wake: { ...next.wake, state: "waking", attempts: 1 }, busy_until: new Date(Date.now() + 60_000).toISOString() }, next.revision);
        setTimeout(() => { void replace({ ...next, revision: next.revision + 2, wake: { ...next.wake!, state: "done", attempts: 1 }, busy_until: undefined }, next.revision + 1); }, 100);
      }
      return done;
    };
    const said = await run.terminals.answer(terminal.id, { button: "no" }, owner);
    assert.deepEqual([said.outcome, said.note, run.woken], ["answered", undefined, []]);
  });

  it("what one of them changes is seen at once in the other, when the store can tell", async () => {
    const memory = new MemoryTerminalStore();
    const listeners = new Set<(terminal: StoredTerminal) => void>();
    /** The same terminals as another process sees them: it hears of every change that isn't its own. */
    const store = Object.assign(Object.create(memory) as MemoryTerminalStore, {
      watch(listener: (terminal: StoredTerminal) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    });
    memory.replace = async (terminal, revision) => {
      const done = await MemoryTerminalStore.prototype.replace.call(memory, terminal, revision);
      if (done) for (const listener of listeners) listener(terminal);
      return done;
    };
    const run = start({ store: memory });
    const web = start({ store });
    const terminal = await opened(run.terminals, BUSES);
    const seen: number[] = [];
    const stop = web.terminals.watch(terminal, ({ revision }) => { seen.push(revision); });
    await run.terminals.update(terminal.id, { text: "title: Which bus today?" });
    assert.deepEqual(seen, [2]);
    stop();
    web.terminals.stop();
    assert.equal(listeners.size, 0);
  });

  it("keeps with each terminal what belongs to all of them, and what belongs to one", async () => {
    const { terminals } = start({ meta: { conversation: "c1", place: "chat" } });
    const reply = await terminals.open({ text: BUSES }, { meta: { place: "call" } });
    assert.ok(reply.ok);
    assert.deepEqual(reply.terminal.meta, { conversation: "c1", place: "call" });
  });
});

describe("telling the agent", () => {
  it("is tried again when it fails, by whichever process comes next", async () => {
    const store = new MemoryTerminalStore();
    const first = start({ store, wake: async () => { throw new Error("The agent is away"); } });
    const terminal = await opened(first.terminals, BUSES);
    await press(first.terminals, terminal, tap("early", "pick"));
    await first.terminals.idle();
    assert.deepEqual(first.errors, [`telling the agent of the terminal ${terminal.id}: The agent is away`]);
    assert.equal((await store.get(terminal.id))!.wake!.state, "pending");
    first.terminals.stop();

    const second = start({ store, wasWoken: async () => false });
    await second.terminals.resume();
    await second.terminals.idle();
    assert.equal(second.woken.length, 1);
    await second.terminals.resume();
    await second.terminals.idle();
    assert.equal(second.woken.length, 1);
  });

  it("isn't repeated when the first try reached the agent after all", async () => {
    const store = new MemoryTerminalStore();
    const first = start({ store, wake: async () => { throw new Error("Lost the connection"); } });
    const terminal = await opened(first.terminals, BUSES);
    await press(first.terminals, terminal, tap("early", "pick"));
    await first.terminals.idle();
    first.terminals.stop();
    const second = start({ store, wasWoken: async () => true });
    await second.terminals.resume();
    await second.terminals.idle();
    assert.deepEqual(second.woken, []);
    assert.equal((await store.get(terminal.id))!.wake!.state, "done");
  });

  const LAYERS = yaml`
    title: Plan
    state: {day: mon}
    layers:
      - id: plan
        inputs: [{id: day, kind: text, label: Day}]
        buttons:
          - {id: search, label: Search, on_tap: [{op: emit, event: search, payload: "{{day}}"}]}
          - {id: done, label: Done}
  `;

  it("of events waits a moment, and gives the latest of each with the state", async () => {
    const { terminals, told } = start();
    const terminal = await opened(terminals, LAYERS);
    for (const day of ["tue", "wed", "thu"]) {
      const now = (await terminals.get(terminal.id))!;
      assert.equal((await press(terminals, now, tap("plan", "search", { inputs: { day } }))).outcome, "done");
    }
    assert.deepEqual(told, []);
    await wait(1_700);
    await terminals.idle();
    assert.deepEqual(told, [`On the terminal "Plan" (${terminal.id}), which has no answer yet:\n- Jo did this: search, with "thu"\nIts state now: {"day":"thu"}`]);
    assert.equal((await terminals.get(terminal.id))!.raised, undefined);
  });

  it("of an answer takes the place of events", async () => {
    const { terminals, told, woken } = start();
    const terminal = await opened(terminals, LAYERS);
    await terminals.act(terminal.id, request(terminal, tap("plan", "search"), tap("plan", "done")), owner);
    await wait(1_700);
    await terminals.idle();
    assert.deepEqual([told.length, woken.length], [0, 1]);
  });
});

describe("records from a cache", () => {
  it("are shown, written by a tap once, and shown again", async () => {
    const caches = new ShopCache();
    const { terminals } = start({ caches });
    const terminal = await opened(terminals, UNPAID);
    assert.deepEqual(terminal.rows!.unpaid!.map((row) => row.customer), ["Amina", "Brian"]);
    const once = request(terminal, tap("open", "paid", { item: "2" }));
    const replies = await Promise.all([terminals.act(terminal.id, once, owner), terminals.act(terminal.id, once, owner)]);
    assert.deepEqual(replies.map((reply) => reply.outcome), ["done", "done"]);
    assert.equal(caches.writes.length, 1);
    assert.deepEqual(caches.writes[0]!.write, [{ op: "update", table: "invoices", id: 2, set: { state: "paid" }, if: { state: "open" } }]);
    assert.deepEqual(caches.contexts, [{ cause: { kind: "tap", terminal: terminal.id }, chain: [`tap:${terminal.id}:${once.key}`] }]);
    assert.deepEqual(replies[0]!.terminal.document.tabs![0]!.list!.items!.map((item) => item.title), ["Amina"]);
    await terminals.idle();
  });

  it("say when somebody else wrote them", async () => {
    const caches = new ShopCache();
    const { terminals } = start({ caches });
    const terminal = await opened(terminals, UNPAID);
    await press(terminals, terminal, tap("open", "paid", { item: "2" }), stranger);
    assert.deepEqual((caches.contexts as Array<{ cause: unknown }>).map(({ cause }) => cause), [{ kind: "tap", terminal: terminal.id, outside: true }]);
    await terminals.idle();
  });

  it("a write that no longer fits gives `changed`, and changes nothing", async () => {
    const caches = new ShopCache();
    const { terminals } = start({ caches });
    const terminal = await opened(terminals, UNPAID);
    caches.invoices[0]!.state = "paid";
    const reply = await press(terminals, terminal, tap("open", "paid", { item: "1" }));
    assert.equal(reply.outcome, "changed");
    assert.deepEqual(caches.writes, []);
  });

  it("follow the cache, and a tap on one that changed meanwhile is held against it", async () => {
    const caches = new ShopCache();
    const { terminals } = start({ caches });
    const terminal = await opened(terminals, UNPAID);
    caches.invoices = caches.invoices.map((row) => row.id === 1 ? { ...row, total: 5000 } : row);
    caches.changed();
    await terminals.idle();
    const now = (await terminals.get(terminal.id))!;
    assert.equal(now.rows!.unpaid![0]!.total, 5000);
    assert.equal((await press(terminals, terminal, tap("open", "paid", { item: "1" }))).outcome, "changed");
    assert.equal((await press(terminals, terminal, tap("open", "paid", { item: "2" }))).outcome, "done");
    await terminals.idle();
  });

  it("don't touch the terminal when nothing in them is different", async () => {
    const caches = new ShopCache();
    const { terminals } = start({ caches });
    const terminal = await opened(terminals, UNPAID);
    caches.changed();
    caches.changed();
    await terminals.idle();
    assert.equal((await terminals.get(terminal.id))!.revision, 1);
  });

  it("run again when the state they depend on changes, and wait for it to be chosen", async () => {
    const caches = new ShopCache();
    const { terminals } = start({ caches });
    const terminal = await opened(terminals, yaml`
      title: Invoices
      state: {customer: null}
      rows:
        theirs: {cache: shop, query: by_customer, args: {customer: "{{customer}}"}}
      layers:
        - id: one
          inputs: [{id: customer, kind: text, label: Customer}]
          list: {from: theirs, title: "{{$item.total}}"}
    `);
    assert.deepEqual(terminal.rows, { theirs: [] });
    assert.equal(caches.queries, 0);
    const reply = await press(terminals, terminal, { act: "set", key: "customer", value: "Brian" });
    assert.deepEqual(reply.terminal.rows!.theirs!.map((row) => row.total), [800]);
  });
});

describe("a process that stops in the middle of a tap that writes", () => {
  async function stoppedAfterWriting(caches: ShopCache, now: () => Date) {
    const store = new MemoryTerminalStore();
    const first = start({ store, caches, now });
    const terminal = await opened(first.terminals, UNPAID);
    const once = request(terminal, tap("open", "paid", { item: "2" }));
    let wrote = () => {};
    const written = new Promise<void>((resolve) => { wrote = resolve; });
    // The write is stored, and this process never hears of it.
    caches.afterWrite = () => { wrote(); return new Promise(() => undefined); };
    void first.terminals.act(terminal.id, once, owner);
    await written;
    first.terminals.stop();
    caches.afterWrite = () => undefined;
    return { store, terminal, once };
  }

  it("is finished by another one, under the same key", async () => {
    let now = new Date("2026-12-26T09:00:00Z");
    const caches = new ShopCache();
    const { store, terminal, once } = await stoppedAfterWriting(caches, () => now);
    assert.ok((await store.get(terminal.id))!.claim);
    now = new Date("2026-12-26T09:01:00Z");
    const second = start({ store, caches, now: () => now });
    const reply = await second.terminals.act(terminal.id, once, owner);
    assert.equal(reply.outcome, "done");
    assert.equal(caches.writes.length, 1);
    const after = (await store.get(terminal.id))!;
    assert.equal(after.claim, undefined);
    assert.deepEqual(after.rows!.unpaid!.map((row) => row.customer), ["Amina"]);
    await second.terminals.idle();
  });

  it("and also when nobody presses again", async () => {
    let now = new Date("2026-12-26T09:00:00Z");
    const caches = new ShopCache();
    const { store, terminal } = await stoppedAfterWriting(caches, () => now);
    now = new Date("2026-12-26T09:01:00Z");
    const second = start({ store, caches, now: () => now });
    await second.terminals.resume();
    await second.terminals.idle();
    const after = (await store.get(terminal.id))!;
    assert.equal(after.claim, undefined);
    assert.equal(Object.values(after.requests)[0]!.outcome, "done");
  });

  it("everything else waits for a tap that is still writing", async () => {
    const caches = new ShopCache();
    const { terminals } = start({ caches });
    const terminal = await opened(terminals, UNPAID);
    let release = () => {};
    caches.afterWrite = () => new Promise<void>((resolve) => { release = resolve; });
    const order: string[] = [];
    const writing = press(terminals, terminal, tap("open", "paid", { item: "2" })).then((reply) => { order.push(reply.outcome); });
    await wait(10);
    const closing = terminals.close(terminal.id).then((closed) => { order.push(`closed ${closed}`); });
    await wait(60);
    assert.deepEqual(order, []);
    release();
    await Promise.all([writing, closing]);
    assert.deepEqual(order, ["done", "closed true"]);
    await terminals.idle();
  });
});

describe("who can do what", () => {
  it("nobody answers without full access", async () => {
    const { terminals } = start();
    const terminal = await opened(terminals, BUSES);
    assert.equal((await press(terminals, terminal, tap("early", "pick"), { access: "reduced" })).outcome, "unchanged");
    const signIn = { access: "sign_in" as const, sign_in_url: "https://ada.example/login" };
    const once = request(terminal, tap("early", "pick"));
    const reply = await terminals.act(terminal.id, once, signIn);
    assert.deepEqual([reply.outcome, reply.sign_in_url], ["sign_in", "https://ada.example/login"]);
    assert.equal(JSON.stringify(reply.terminal).includes("KES"), false);
    // What was sent before signing in is never carried out.
    assert.equal((await terminals.act(terminal.id, once, owner)).outcome, "sign_in");
    assert.equal((await press(terminals, terminal, tap("early", "pick"))).outcome, "answered");
  });

  it("a button can need signing in, or be out of use", async () => {
    const { terminals } = start();
    const terminal = await opened(terminals, BUSES);
    const reader = { access: "full" as const, sign_in_for: ["early/pick"], sign_in_url: "https://ada.example/login", unavailable: { "late/pick": "Sold out." } };
    const seen = await terminals.read(terminal.id, reader);
    assert.equal(seen.document.tabs![0]!.buttons![0]!.needs_sign_in, true);
    assert.equal(seen.document.tabs![1]!.buttons![0]!.unavailable, "Sold out.");
    assert.equal((await press(terminals, terminal, tap("early", "pick"), reader)).outcome, "sign_in");
    assert.equal((await press(terminals, terminal, tap("late", "pick"), reader)).outcome, "unchanged");
  });
});

describe("secrets and files", () => {
  it("a secret is kept elsewhere, and only its reference is stored", async () => {
    const kept: Array<readonly [value: string, title: string, by: TerminalPerson]> = [];
    const { terminals, store, woken } = start({ keepSecret: async (value, { terminal: { document }, input, by }) => { kept.push([value, document.title, by]); return `vault://vlt_1/${input}`; } });
    const terminal = await opened(terminals, yaml`
      title: Sign in
      tabs:
        - id: a
          label: A
          inputs: [{id: key, kind: secret, label: API key, required: true}]
          buttons: [{id: save, label: Save}]
    `);
    assert.equal((await press(terminals, terminal, tap("a", "save"))).outcome, "invalid");
    const reply = await press(terminals, terminal, tap("a", "save", { secrets: { key: "sk-very-secret" } }));
    assert.equal(reply.outcome, "answered");
    await terminals.idle();
    assert.deepEqual(kept, [["sk-very-secret", "Sign in", reply.terminal.answers[0]!.by]]);
    assert.equal(JSON.stringify(await store.list()).includes("very-secret"), false);
    assert.match(woken[0]!, /API key \(key\): a secret, kept as vault:\/\/vlt_1\/key\./);
    assert.equal(JSON.stringify(reply).includes("very-secret"), false);
  });

  it("a file is kept first, and then named by the tap", async () => {
    const files = new Map<string, { type: string; bytes: Uint8Array; name?: string }>();
    const { terminals } = start({ files: { keep: async (file) => { files.set("f1", file); return "f1"; }, read: async (id) => files.get(id) ?? null } });
    const terminal = await opened(terminals, yaml`
      title: Receipt
      tabs:
        - id: a
          label: A
          inputs: [{id: receipt, kind: file, label: Receipt, accept: [image/*, .pdf]}]
          buttons: [{id: send, label: Send}]
    `);
    const bytes = new Uint8Array([1, 2, 3]);
    assert.deepEqual(await terminals.keepFile(terminal.id, { type: "text/html", name: "a.html", bytes }, owner), { problem: "This kind of file isn't taken here." });
    assert.ok("problem" in await terminals.keepFile(terminal.id, { type: "image/png", bytes }, { access: "reduced" }));
    assert.deepEqual(await terminals.keepFile(terminal.id, { type: "image/png", name: "r.png", bytes }, owner), { file: "f1" });
    assert.equal((await press(terminals, terminal, tap("a", "send", { inputs: { receipt: ["f9"] } }))).outcome, "invalid");
    // What people gave can't be read back through the terminal.
    assert.equal(await terminals.readFile(terminal.id, "f1"), null);
    const reply = await press(terminals, terminal, tap("a", "send", { inputs: { receipt: ["f1"] } }));
    assert.equal(reply.outcome, "answered");
    assert.deepEqual(reply.terminal.answers[0]!.inputs, { receipt: ["f1"] });
  });
});

describe("watching", () => {
  it("hears of each change this process makes, and of those others make", async () => {
    const store = new MemoryTerminalStore();
    const first = start({ store });
    const second = start({ store });
    const terminal = await opened(first.terminals, BUSES);
    const [here, there]: [StoredTerminal[], StoredTerminal[]] = [[], []];
    first.terminals.watch(terminal, (now) => here.push(now));
    const stop = second.terminals.watch(terminal, (now) => there.push(now));
    await first.terminals.update(terminal.id, { text: "title: Which train?" });
    assert.deepEqual(here.map((one) => one.revision), [2]);
    assert.equal(there.length, 0);
    await wait(2_100);
    assert.deepEqual(there.map((one) => one.document.title), ["Which train?"]);
    stop();
    await first.terminals.update(terminal.id, { text: "title: Which plane?" });
    await wait(2_100);
    assert.equal(there.length, 1);
  });
});
