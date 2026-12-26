import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { replyText, type Message } from "glove-core";
import { drawDraft } from "../src/draft";
import { MarkerScanner, type MarkerState } from "../src/markers";
import { terminalReplyReader } from "../src/reply";
import type { TerminalTemplate } from "../src/template";
import { agent, type Step } from "./agent";
import { service } from "./service";
import { yaml } from "./helpers";

const BUS = yaml`
  I found two buses that get you there before noon.

  <terminal format="yaml">
  title: Which bus?
  tabs:
    - id: early
      label: 6:30 departure
      content: Arrives 10:45
      buttons:
        - id: pick
          label: Pick this one
    - id: late
      label: 8:00 departure
      content: Arrives 11:50
      buttons:
        - id: pick
          label: Pick this one
  </terminal>
  Tell me which you like.
`;
const READ = "I found two buses that get you there before noon.\n\nTell me which you like.\n";

/** Everything the scanner makes of a text that comes in these pieces. */
function scan(pieces: ReadonlyArray<string>, { cutOff = false, from }: { cutOff?: boolean; from?: MarkerState } = {}) {
  const scanner = new MarkerScanner(from);
  const steps = [...pieces.flatMap((piece) => scanner.read(piece)), ...scanner.end(cutOff)];
  const text = steps.flatMap((step) => step.kind === "text" ? [step.text] : []).join("");
  return { text, found: scanner.found, state: scanner.state, held: scanner.held };
}

describe("markers", () => {
  const TRICKY = [
    BUS,
    "<terminal>\ntitle: A\n</terminal>",
    "<terminal format=\"json\">  \n{}\n</terminal>   \nafter",
    "a <terminal>\ntitle: A\n</terminal>\n",
    " <terminal>\n",
    "```\n<terminal>\ntitle: A\n</terminal>\n```\n<terminal>\ntitle: B\n</terminal>\n",
    "~~~~yaml\n```\n<terminal>\n~~~\n<terminal>\n~~~~\nout\n",
    "1. Like this:\n   ```\n<terminal>\n   ```\n<terminal>\nx: 1\n</terminal>\n",
    "``` inline ``` code\n<terminal>\ntitle: A\n</terminal>\n",
    "<terminal>\n<terminal>\n```\n</terminal>\n</terminal>\nleft",
    "<terminal format=\"ini\">\n</terminal>\n",
    "<terminal format='yaml'>\n<3 this\n<\n<t",
    "one\r\n<terminal>\r\ntitle: A\r\n</terminal>\r\ntwo\r\n",
    "<terminal>\ntitle: A\n<terminal>\ntitle: B\n</terminal>\n<terminal format=\"toml\">\na = 1\n",
    "",
    "\n\n<terminal",
  ];

  it("are found the same however the text is cut up", () => {
    let seed = 7;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (const text of TRICKY) {
      const whole = scan([text]);
      assert.deepEqual(scan([...text]), whole, JSON.stringify(text));
      for (let round = 0; round < 40; round++) {
        const pieces: string[] = [];
        for (let at = 0; at < text.length;) { const size = 1 + Math.floor(random() * 9); pieces.push(text.slice(at, at + size)); at += size; }
        assert.deepEqual(scan(pieces), whole, JSON.stringify(pieces));
      }
    }
  });

  it("are found the same when the reply is cut off anywhere and goes on in another", () => {
    for (const text of TRICKY) {
      const whole = scan([text]);
      for (let at = 0; at <= text.length; at++) {
        const first = scan([text.slice(0, at)], { cutOff: true });
        const second = scan([text.slice(at)], { from: first.state });
        const message = `${JSON.stringify(text)} at ${at}`;
        // A finished marker at the very end counts at once, so the blank rest of its line can stay behind.
        const read = first.text + second.text;
        if (read !== whole.text) assert.equal(read.replaceAll(/\s/g, ""), whole.text.replaceAll(/\s/g, ""), message);
        const sources = (found: typeof whole.found) => found.filter((one) => one.whole).map((one) => [one.format, one.source.trim()]);
        assert.deepEqual(sources([...first.found, ...second.found]), sources(whole.found), message);
        assert.deepEqual(new Set([...first.found, ...second.found].map((one) => one.number)), new Set(whole.found.map((one) => one.number)), message);
      }
    }
  });

  it("count only at the start of a line, outside code, and in the forms there are", () => {
    const sources = (text: string) => scan([text]).found.map((one) => `${one.format} ${one.whole ? "whole" : "open"}: ${one.source.trim()}`);
    assert.deepEqual(sources(TRICKY[2]!), ["json whole: {}"]);
    assert.deepEqual(sources(TRICKY[3]!), []);
    assert.deepEqual(sources(TRICKY[4]!), []);
    assert.deepEqual(sources(TRICKY[5]!), ["yaml whole: title: B"]);
    assert.deepEqual(sources(TRICKY[6]!), []);
    assert.deepEqual(sources(TRICKY[7]!), ["yaml whole: x: 1"]);
    assert.deepEqual(sources(TRICKY[8]!), ["yaml whole: title: A"]);
    assert.deepEqual(sources(TRICKY[9]!), ["yaml whole: <terminal>\n```"]);
    assert.deepEqual(sources(TRICKY[10]!), []);
    assert.deepEqual(sources(TRICKY[13]!), ["yaml whole: title: A\n<terminal>\ntitle: B", "toml open: a = 1"]);
    assert.equal(scan([TRICKY[9]!]).text, "</terminal>\nleft");
    assert.equal(scan([TRICKY[11]!]).text, TRICKY[11]);
  });

  it("are held back while a line could still be one", () => {
    const scanner = new MarkerScanner();
    assert.deepEqual(scanner.read("Hi.\n<term"), [{ kind: "text", text: "Hi.\n" }]);
    assert.deepEqual(scanner.read("inals> are"), [{ kind: "text", text: "<terminals> are" }]);
    assert.deepEqual(scanner.read(" nice\n<"), [{ kind: "text", text: " nice\n" }]);
    assert.deepEqual(scanner.end(false), [{ kind: "text", text: "<" }]);
  });
});

// ─── Through an agent ─────────────────────────────────────────────────────────

async function reading(steps: Step[], options: { templates?: TerminalTemplate[]; open?: () => Promise<never> } = {}) {
  const { terminals, errors } = service({ templates: options.templates ?? [] });
  const run = agent(steps);
  run.glove.addReplyReader!(terminalReplyReader({
    open: options.open ?? ((source) => terminals.open(source)),
    notify: run.glove.notifySubscribers,
    failed: (error) => { errors.push(String(error)); },
  }));
  return { ...run, terminals, errors };
}

const replyOf = (result: unknown): string => {
  const reply = result as { messages?: Message[]; text?: string };
  return reply.text ?? reply.messages!.map((message) => message.text).join("");
};

describe("a terminal in a reply", () => {
  it("opens, and nobody reads its description", async () => {
    const run = await reading([{ text: BUS }, { text: "Good." }]);
    const result = await run.glove.processRequest("Which buses are there?");
    const [terminal] = await run.terminals.list();
    assert.equal(terminal!.document.title, "Which bus?");
    assert.equal(run.text(), READ);
    assert.equal(replyOf(result), READ);
    const drafts = run.of("terminal_draft");
    assert.deepEqual(drafts[0]!.document, { title: "" });
    assert.deepEqual(drafts.at(-1)!.document.tabs.map((tab: { label: string }) => tab.label), ["6:30 departure", "8:00 departure"]);
    assert.equal(new Set(drafts.map((one) => one.draft)).size, 1);
    assert.deepEqual(run.of("terminal_opened"), [{ id: terminal!.id, url: `https://ada.example/t/${terminal!.token}`, draft: drafts[0]!.draft }]);
    assert.deepEqual(run.of("terminal_dropped"), []);
    // The history keeps the reply as it was written, and says what stands where.
    const saved = (await run.store.getMessages()).find((message) => message.sender === "agent")!;
    assert.equal(saved.text, BUS);
    assert.deepEqual(saved.reply_parts!.map(({ kind, id }) => ({ kind, id })), [{ kind: "terminal", id: terminal!.id }]);
    assert.equal(replyText(saved, (part) => `${part.url}\n`), READ.replace("noon.\n\n", `noon.\n\nhttps://ada.example/t/${terminal!.token}\n`));
    // The agent is told in its next request.
    await run.glove.processRequest("ok");
    assert.match(JSON.stringify(run.requests[1]), new RegExp(`Which bus\\?.{1,8} is open and the person can see it\\. Its id is ${terminal!.id}`));
  });

  it("that is refused goes away, and the agent puts it right in the same turn", async () => {
    const wrong = "Here:\n<terminal>\ntitle: Pick\ntabs:\n  - id: a\n</terminal>\n";
    const right = "<terminal>\ntitle: Pick\ntabs:\n  - {id: a, label: A}\n</terminal>\n";
    const run = await reading([{ text: wrong }, { text: right }]);
    const result = await run.glove.processRequest("go");
    assert.equal(run.requests.length, 2);
    assert.match(JSON.stringify(run.requests[1]), /tabs\[0\]\.label/);
    assert.equal(run.of("terminal_dropped").length, 1);
    assert.equal(run.of("terminal_dropped")[0]!.reason, "refused");
    assert.equal((await run.terminals.list()).length, 1);
    assert.equal(replyOf(result).trim(), "Here:");
  });

  it("that has no end goes away, and the agent is told", async () => {
    const run = await reading([{ text: "Look:\n<terminal>\ntitle: Pick\n" }, { text: "Sorry." }]);
    const result = await run.glove.processRequest("go");
    assert.deepEqual(run.of("terminal_dropped").map((one) => one.reason), ["cut_off"]);
    assert.match(JSON.stringify(run.requests[1]), /ended before the terminal's/);
    assert.deepEqual(await run.terminals.list(), []);
    assert.equal(replyOf(result), "Look:\n\nSorry.");
  });

  it("that is cut off at the output limit is one terminal, wherever the cut is", async () => {
    for (let at = 40; at < BUS.length; at += 23) {
      const run = await reading([{ text: BUS.slice(0, at), stop: "max_tokens" }, { text: BUS.slice(at) }]);
      const result = await run.glove.processRequest("go");
      const open = await run.terminals.list();
      assert.equal(open.length, 1, `at ${at}`);
      assert.equal(open[0]!.document.tabs!.length, 2, `at ${at}`);
      assert.equal(run.text().replaceAll("\n", ""), READ.replaceAll("\n", ""), `at ${at}`);
      assert.equal(replyOf(result).replaceAll("\n", ""), READ.replaceAll("\n", ""), `at ${at}`);
      assert.deepEqual(run.of("terminal_dropped"), [], `at ${at}`);
      assert.ok(new Set(run.of("terminal_draft").map((one) => one.draft)).size <= 1, `at ${at}`);
      assert.equal(JSON.stringify(run.requests[1]).includes("ended before the terminal's"), false);
    }
  });

  it("in a request that fails and is sent again opens once", async () => {
    const run = await reading([{ text: BUS, fails: true }, { text: BUS }]);
    await run.glove.processRequest("go");
    assert.equal((await run.terminals.list()).length, 1);
    assert.deepEqual(run.of("terminal_dropped").map((one) => one.reason), ["retried"]);
    assert.equal(run.of("terminal_opened").length, 1);
  });

  it("only counts in the agent's own words", async () => {
    const quoted = "Say:\n<terminal>\ntitle: Mine\ntabs: [{label: A}]\n</terminal>\n";
    const run = await reading([
      { reasoning: quoted, calls: [{ tool_name: "look", input_args: {}, id: "1" }] },
      { text: `They wrote:\n\`\`\`\n${quoted}\`\`\`\n` },
    ]);
    const result = await run.glove.processRequest(quoted);
    assert.deepEqual(await run.terminals.list(), []);
    assert.equal(replyOf(result), `They wrote:\n\`\`\`\n${quoted}\`\`\`\n`);
  });

  it("can stand beside others, and beside calls", async () => {
    const two = "<terminal>\ntitle: One\ntabs: [{label: A}]\n</terminal>\nand\n<terminal format=\"json\">\n{\"title\": \"Two\", \"tabs\": [{\"label\": \"B\"}]}\n</terminal>\n";
    const run = await reading([{ text: two, calls: [{ tool_name: "look", input_args: {}, id: "1" }] }, { text: "Done." }]);
    await run.glove.processRequest("go");
    assert.deepEqual((await run.terminals.list()).map((one) => one.document.title).sort(), ["One", "Two"]);
    // Told after the results of the calls, once.
    const next = run.requests[1]!.map((message) => message.text).join("\n");
    assert.equal(next.split("is open and the person can see it").length - 1, 2);
    assert.equal(run.text(), "and\nDone.");
  });

  it("that the host can't open doesn't end the turn", async () => {
    const run = await reading([{ text: BUS }, { text: "I couldn't show it." }], { open: async () => { throw new Error("The disk is full"); } });
    await run.glove.processRequest("go");
    assert.deepEqual(run.errors, ["Error: The disk is full"]);
    assert.match(JSON.stringify(run.requests[1]), /for a reason that isn't in what you wrote: The disk is full/);
  });
});

describe("a draft", () => {
  it("holds only what is complete, at every length", () => {
    const source = BUS.split("\n").slice(3, -3).join("\n");
    let last = 0;
    for (let at = 1; at <= source.length; at++) {
      const draft = drawDraft(source.slice(0, at), "yaml");
      if (!draft) continue;
      for (const tab of draft.tabs ?? []) {
        assert.ok(tab.id && tab.label, `at ${at}`);
        for (const button of tab.buttons ?? []) assert.ok(button.id && button.label, `at ${at}`);
      }
      const size = JSON.stringify(draft).length;
      assert.ok(size >= last, `smaller at ${at}`);
      last = size;
    }
  });

  it("is a card whatever it becomes, with holes filled and unfinished parts left out", () => {
    const draft = drawDraft(yaml`
      title: Where to stay
      state:
        listings: [{id: l1, name: Alfama loft, lat: 1, lng: 2}]
        selected: l1
      background: {type: map, bind: {pins: listings}}
      layers:
        - id: results
          kind: rail
          title: All
          list:
            from: listings
            title: "{{$item.name}}"
        - id: stay
          title: "{{listings.@selected.name}}"
          when: {equals: {path: selected}}
          buttons:
            - {id: book, label: Book, action: {tool: book_st}, on_tap: [{op: pu}]}
            - {id: open
    `, "yaml") ?? drawDraft("title: x\n", "yaml");
    assert.deepEqual(draft, { title: "x" });
    const whole = drawDraft(yaml`
      title: Where to stay
      state:
        listings: [{id: l1, name: Alfama loft, lat: 1, lng: 2}]
        selected: l1
      background: {type: map, bind: {pins: listings}}
      layers:
        - id: results
          kind: rail
          title: All
          list:
            from: listings
            title: "{{$item.name}}"
        - id: stay
          title: "{{listings.@selected.name}}"
          when: {exists: selected}
          buttons:
            - {id: book, label: Book, action: {tool: book_st}}
            - {id: half}
    `, "yaml");
    assert.deepEqual(whole!.tabs!.map((tab) => [tab.id, tab.label]), [["results", "All"], ["stay", "Alfama loft"]]);
    assert.deepEqual(whole!.tabs![0]!.list!.items, [{ id: "l1", title: "Alfama loft" }]);
    assert.deepEqual(whole!.tabs![1]!.buttons, [{ id: "book", label: "Book" }]);
  });

  it("of a template is filled with what has come", () => {
    const invoice: TerminalTemplate = {
      template: "invoice",
      data: { type: "object", required: ["number", "customer"], properties: { number: { type: "string" }, customer: { type: "string" } } },
      document: { title: "Invoice {{$data.number}}", tabs: [{ id: "a", label: "{{$data.customer}}", buttons: [{ id: "ok", label: "OK" }] }] },
    };
    assert.deepEqual(drawDraft("template: invoice\ndata:\n  number: 204\n", "yaml", { templates: [invoice] }), { title: "Invoice 204", tabs: [{ id: "a", label: "Invoice 204", buttons: [{ id: "ok", label: "OK" }] }] });
    assert.equal(drawDraft("template: inv\n", "yaml", { templates: [invoice] }), undefined);
  });
});
