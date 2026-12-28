# glove-terminals

Screens an agent makes for the people it works with: options to choose from, a form,
things to compare, a list, a map. The agent describes one as plain data. People get
something to tap, in your app, in a chat app or in a browser. The agent gets their answer
once, even if it comes two days later and your server was restarted in between.

They have nothing to do with a command line. Together with
[`glove-caches`](../glove-caches/README.md) they are the successors to the display manager
of `glove-core`:
[what becomes what](https://glove.dterminal.net/docs/terminals#display-stack).

```sh
pnpm add glove-terminals
```

The protocol itself is in [docs/terminals.md](./docs/terminals.md), with a table of where
the code keeps each of its rules.

## An agent with terminals

```ts
import { createServer } from "node:http";
import { Glove } from "glove-core";
import { mountTerminals } from "glove-terminals";
import { FileTerminalStore } from "glove-terminals/file";
import { createTerminalHandler } from "glove-terminals/http";
import { nodeListener } from "glove-terminals/node";

const glove = new Glove({
  model,
  store,
  systemPrompt: "You help Jo get around.",
  compaction_config: { compaction_instructions: "Keep what was agreed." },
}).build();

const terminals = await mountTerminals(glove, {
  store: new FileTerminalStore({ directory: "./data/terminals" }),
  agent: "ada",
  shownAs: { name: "Ada", works_for: "Jo" },
  link: ({ token }) => `https://go.example.com/t/${token}`,
  prime: true, // Tells the model how to write one, in its system prompt. The default.
});

const handle = createTerminalHandler({
  terminals,
  access: async ({ request }) => {
    const person = await signedIn(request);
    return { access: "full", ...(person ? { by: { ...person, outside: person.id !== "jo" } } : {}) };
  },
});
createServer(nodeListener(handle, { origin: "https://go.example.com" })).listen(8080);

await glove.processRequest("Which bus gets me to Nakuru before noon?");
```

With `prime`, `mountTerminals` puts a guide to writing terminals in front of the agent's
system prompt, and `unmount()` takes it out again. It is on unless you pass `false`. To write
the prompt yourself, turn it off and put `terminalGuide()` where you want it.

The model then writes a terminal in its reply, where it should stand:

```text
Two buses get you there before noon.

<terminal>
title: Which bus?
tabs:
  - id: early
    label: 6:30 departure
    headline: {value: "KES 1,450", kind: price}
    summary: Direct, 4h 15m
    buttons:
      - {id: pick, label: Pick this one, value: KQ-0630}
  - id: late
    label: 8:00 departure
    headline: {value: "KES 1,200", kind: price}
    summary: One stop, 3h 50m
    buttons:
      - {id: pick, label: Pick this one, value: KQ-0800}
</terminal>
```

Nobody ever sees that description. People read the first line, and the terminal opens at its
link. When Jo presses a button there, the agent gets a turn of its own,
which begins with this:

```text
The terminal "Which bus?" (trm_Zk3QeW9rT1uB) was answered by Jo, with a tap.
- 6:30 departure (early): Pick this one (pick). Value: KQ-0630.
```

These are the tools it gets as well:

| Tool | What the agent does with it |
| --- | --- |
| `glove_terminal_open` | Opens a terminal with a call: when nothing it writes is shown as text, or when it needs the link |
| `glove_terminal_update` | Changes one that is open, by the parts that differ |
| `glove_terminal_check` | Reads one as it stands, lists them, or closes one |
| `glove_terminal_answer` | Answers for somebody who said it in words |
| `glove_terminal_` and a template's name | Opens that template |
| `glove_terminal_save` | Keeps a design as a template, with `savedTemplates` |
| `glove_terminal_icons` | Looks for an icon, with `icons` |

When a description can't work, the agent is told where and why in the same turn, and
writes it again. Anything smaller, such as an icon that doesn't exist, is left out, and it
is told of that too.

## In your app

Subscribers of the agent get four events. `text_delta` never holds a part of a description.

| Event | Holds | What to do |
| --- | --- | --- |
| `terminal_draft` | `draft`, `document` | Draw the document as a card, with nothing in it that works. It comes again as more is written |
| `terminal_dropped` | `draft`, `reason`, `message?` | Take that draft away |
| `terminal_opened` | `id`, `url`, `draft?` | Put the terminal in the draft's place, or where the reply is now |
| `terminal_changed` | `id`, `revision`, `status` | Read it again |

### With your own components

A terminal's link gives its data to whoever asks for it, much as a page gives chat apps a
preview. So a terminal can be drawn by your app, with the components it already has. In
React, say once what each part looks like:

```tsx
import { createTerminalView } from "glove-react/terminals";

export const Terminal = createTerminalView({
  Card: ({ terminal, children }) => (
    <section className="card"><h3>{terminal.title}</h3>{children}</section>
  ),
  Button: ({ button }) => (
    <button className={`btn btn-${button.style ?? "plain"}`} onClick={button.press} disabled={button.disabled}>
      {button.label}
    </button>
  ),
  Input: ({ input }) => (
    <input className="field" type={input.type} value={input.value} onChange={(event) => input.set(event.target.value)} />
  ),
});
```

`Terminal` draws any terminal with those. It reads the data from the link, keeps it in
step with the host, holds what people put in, sends their answer, shows what is wrong
with it, and asks before a button that takes two taps. `glove-react` has an entry in its timeline where the
agent wrote a terminal, so in a chat it goes here:

```tsx
<Render
  glove={glove}
  renderTerminal={({ entry }) => <Terminal url={entry.url} draft={entry.draft} />}
/>
```

`draft` shows the terminal while the agent still writes it. In any other place, a `url` is
enough. A part you leave out is a plain element with a `data-terminal` attribute to style
it by. Each part is given what it draws, and also `terminal` and `tab`:

| Part | Gets | Draws |
| --- | --- | --- |
| `Card` | `children` | Around everything. `terminal` has the title, the prompt and who asks |
| `Tabs`, `Tab` | `tab` | The row of tabs, when one is open at a time |
| `Panel` | `tab`, `children` | Around the content of one tab |
| `Heading`, `Headline`, `Summary`, `Facts`, `Content`, `Images`, `Files`, `Source` | What it draws, such as `facts` | What the agent says. `Content` gets Markdown |
| `List`, `Item` | `section`, `item`, `children` | Things to go through. An item that can be tapped has `item.press` |
| `Field` | `input`, `children` | Around an input: its label |
| `Input` | `input` | Text, numbers, email addresses, phone numbers, days and secrets |
| `Choice`, `Upload`, `Location` | `input` | The other kinds of input |
| `Hint`, `Problem` | `hint`, `problem` | What a button will do, and what is wrong with an input |
| `Buttons`, `Button` | `button` | The row, and each button in it |
| `Confirm` | `asking` | The question before a second tap. It uses your `Button` |
| `Answer` | `answer` | What was answered, by whom, and how the button's action went |
| `Notice`, `Loading`, `Icon` | `notice`, `name` | Messages, the time before there is anything to see, and your icons |

`useTerminal({ url, draft })` gives the same data and functions without any parts, for
drawing all of it yourself. `glove-terminals/client` is what both are made of, and
[needs no React](#clients-of-your-own). An app on another site than the links has to be in
`origins` of the [web handler](#links).

### In saved conversations

The agent's history keeps its reply as it wrote it, and `reply_parts` says where the
terminals stood. `replyText` gives what people read, with whatever you put in their place:

```ts
import { replyText } from "glove-core";

for (const message of await glove.store.getMessages()) {
  if (message.sender === "agent") console.log(replyText(message, (part) => part.url));
}
```

## Links

`createTerminalHandler` takes a web `Request` and gives a `Response`, for the page, the
terminal as data, what people do, its changes as they happen, and files. All of them are
at the terminal's own address or below it, so in Next.js this is `app/t/[...path]/route.ts`:

```ts
export const GET = handle;
export const POST = handle;
```

`access` is asked for every request, and decides who somebody is and what they get:

| It returns | They |
| --- | --- |
| `{ access: "full", by }` | See it and can answer |
| `{ access: "reduced" }` | See it without its buttons |
| `{ access: "sign_in", signInUrl }` | Get its title and the way to sign in |
| `{ access: "none" }` | Get what they would for a link that leads nowhere |

**Only `outside: false` in `by` makes somebody the person the agent works for.** Leave it
out, or leave out `by`, and their answer counts as an outsider's. `signInFor: ["early/pick"]`
asks for signing in at one button and `["*"]` at every one that answers, and `unavailable:
{ "early/pick": "Sold out" }` says why one can't be pressed.

Chat apps read a link without signing in, so the preview they show holds what `access`
gives a stranger: the title and prompt for `full` and `reduced`, only the title for
`sign_in`, and nothing for `none`.

| Option | |
| --- | --- |
| `previewImage` | Gives the address of a picture for the preview. Anybody may see it |
| `page` | Another web page. See below |
| `origins` | Other web sites of yours whose pages draw terminals, such as `https://app.example.com` |
| `frames` | Sites that may show the page in a frame. None when left out |
| `perMinute` | How often one link is answered. `{ looks: 600, acts: 120 }` when left out |
| `maxFileBytes` | The largest file. 20 MB when left out |

An answer is only taken from the terminal's own page, from one of `origins`, or from
something that isn't a browser. Behind a proxy, give `nodeListener` the `origin` people
use, or no page counts as its own.

`terminals.withdraw(id)` takes a link back for good.

### The page

The page is drawn on the server, works in light and dark, and changes while people look at
it. Change how it looks with CSS, most of it with the variables at the top of
[`style.ts`](./src/web/style.ts), and what it says with `words`:

```ts
import { createTerminalPage } from "glove-terminals/page";

const page = createTerminalPage({
  css: ":root { --terminal-accent: #14693f; --terminal-mark: #7fd3a4; --terminal-radius: 6px; }",
  words: { asks: "{agent} fragt", sign_in: "Anmelden" },
});
```

Or give `page` a function of your own that returns HTML. Everything around it, such as the
headers, the preview's rules and the limits, stays the same.

### Many agents behind one address

Terminals belong to one agent. Where each person or conversation has its own, find out
whose terminal a link leads to, and build that agent:

```ts
import { agentOf, agentsWithWork } from "glove-terminals";

const kept = new FileTerminalStore({ directory: "./data/terminals" });

export const forEverybody = createTerminalHandler({
  terminals: async (token) => {
    const agent = await agentOf(kept, token);
    return agent === undefined ? undefined : (await assistant(agent)).terminals;
  },
  access: ({ request, terminal }) => accessOf(request, terminal.agent),
});

// When the application starts: answers that came just before it stopped.
for (const agent of await agentsWithWork(kept)) await assistant(agent);
```

`assistant` is yours. It builds the agent and mounts its terminals, or gives the one that
is there already. `mountTerminals` goes on with whatever was left.

## Who answered, and what that permits

An answer from the person the agent works for is their word, as if they had typed it. An
answer from anybody else is information:

- The agent is told that it came from outside and permits nothing.
- In a turn that such an answer started or joined, a permission its owner gave for good
  doesn't count. They are asked again.
- A button somebody else presses never runs a tool that needs the owner's permission.

Somebody can also answer in words, and the agent then calls `glove_terminal_answer`. Who
that is comes from the call's `actor`, or from `speaker`, and never from the model. A
button with a `confirm`, a file and a secret always need the person's own tap, and a tool
that needs permission asks for it as usual.

```ts
const spoken = await mountTerminals(glove, {
  store: kept,
  link,
  speaker: () => ({ id: "jo", name: "Jo", outside: false, via: "voice" }),
  // Nobody reads what a voice agent writes, so it only opens terminals with the tool.
  inReplies: false,
});
```

An agent reaches all of its own terminals. If it talks with several people, let it reach
only those of the conversation it is in, or one of them could ask it about another's.
`withhold` keeps single tools from it:

```ts
const careful = await mountTerminals(glove, {
  store: kept,
  link,
  meta: { conversation: "chat-7" },
  reaches: ({ meta }) => meta?.conversation === "chat-7",
  withhold: (tool) => tool === "glove_terminal_update",
});
```

## Buttons that do something

A button can carry one call of a tool the agent has:

```yaml
- id: book
  label: Book it
  confirm: Book for KES 1,450?
  action:
    tool: book_bus
    input: {bus: early, seats: "{{$inputs.seats}}"}
```

The call is made when the answer is in, with every check it would get if the agent made
it. The owner's own tap is their permission for that one call. It is made once, never
again, and then the agent is told how it ended. If your process stops in the middle, the agent is
told that nobody knows whether it went through.

People see what the call will do in a sentence the agent can't write. Give better ones than
*Runs book_bus with bus: early*:

```ts
const booking = await mountTerminals(glove, {
  store: kept,
  link,
  describeAction: ({ tool, input }) => tool === "book_bus" ? `Books the ${String(input?.bus)} bus and pays for it.` : undefined,
});
```

A tap can do more than answer: tell the agent something with `emit`, or change a record
with `write`. The protocol has the details under
[Operations](./docs/terminals.md#operations).

## Records from a cache

With the caches of [glove-caches](../glove-caches/README.md), a terminal shows records and
its buttons change them, with no agent running. Open terminals follow every change.

```ts
import { mountCaches } from "glove-caches";
import { FileCacheStore } from "glove-caches/file";

const caches = mountCaches(glove, {
  store: new FileCacheStore({ directory: "./data/caches" }),
  agent: "ada",
  // A new design may not break a terminal that is open.
  checkDesign: (design) => shop.checkDesign(design),
});
const shop = await mountTerminals(glove, { store: kept, agent: "ada", link, caches });
```

Give both the same store of caches. One in another process doesn't hear of a change.

## Templates

A template is a terminal designed in advance. The agent gives it data, which can fill holes
and nothing else. Each one has a tool of its own, with that data as its parameters. Four
come with the package:

| Template | For |
| --- | --- |
| `productComparison` | Up to 6 products side by side, described by the same facts |
| `priceComparison` | The same thing at up to 10 sellers, with totals added up and the lowest first |
| `placesMap` | Up to 50 places on a map and in a list, one of which can be chosen |
| `routeMap` | Up to 6 routes on a map, one of which can be chosen |

Write your own in one of the four formats, or as a function:

```ts
import { readFile } from "node:fs/promises";
import { describeProblems, readTemplate, type TerminalTemplate } from "glove-terminals";
import { FileTemplateStore } from "glove-terminals/file";
import { placesMap, priceComparison } from "glove-terminals/templates";

const invoice = readTemplate({ text: await readFile("./templates/invoice.yaml", "utf8") });
if ("problems" in invoice) throw new Error(describeProblems(invoice.problems));

const reminder: TerminalTemplate = {
  template: "reminder",
  about: "Ask whether something is done",
  data: { type: "object", required: ["task"], properties: { task: { type: "string" } } },
  document: ({ task }) => ({
    title: String(task),
    tabs: [{ label: "Done?", buttons: [{ id: "done", label: "Done" }, { id: "later", label: "Later", quiet: true }] }],
  }),
};

const designed = await mountTerminals(glove, {
  store: kept,
  link,
  templates: [invoice.template, reminder, priceComparison, placesMap],
  // Lets the agent keep designs of its own.
  savedTemplates: new FileTemplateStore("./data/templates.json"),
});
```

## Secrets, files, pictures and icons

What a terminal can hold depends on what you give it. A document that asks for something
you didn't set up is refused, or the part is left out, and the agent hears why.

| Option | |
| --- | --- |
| `keepSecret` | Gets what somebody typed into a `secret` input, with the terminal and who it was, and returns a reference to it. Everything else, the agent and the store included, only ever has the reference |
| `files` | Where files go that people give, and where the ones the agent shows come from. `FileTerminalFiles` keeps them in a folder |
| `pictures` | Sites that pictures may come from, such as `["images.example.com"]`, or a function that decides. **No picture is shown without it**, because an address can carry words out to whoever runs the site |
| `icons` | The names of the icons you draw. The page gets the drawings from `createTerminalPage({ icon })`. One emoji always works |
| `backgrounds` | Backgrounds of your own for a full screen, such as `acme:floor-plan` |
| `maxBytes` | The largest document, if 256 KiB is too little |

What a person uploads is for the agent, and can't be opened through the link again.

## Hearing of things in your code

| Option | Called |
| --- | --- |
| `answered` | With each answer, and the line it leaves in the chat: `Which bus? → 6:30 departure: Pick this one` |
| `changed` | When a terminal looks different to people |
| `failed` | When something in the background failed. It is printed when left out |

`mountTerminals` returns the terminals for your own code too: `open`, `update`, `close`,
`get`, `list`, `answer`, `act`, `read`, `watch` and `withdraw`. `unmount()` takes everything
off the agent again, and the terminals stay stored.

```ts
const asked = await terminals.open({
  document: { title: "Send the report?", expires: "12h", tabs: [{ label: "Report for May", buttons: [{ id: "send", label: "Send it" }] }] },
});
if (asked.ok) await sendMessage(`The report is ready: ${asked.url}`);
```

## Where terminals are kept

There is no default, so nobody finds out late that the answers were only in memory.

- **`FileTerminalStore`** from `glove-terminals/file` keeps each terminal in a file. Several
  processes on one machine can use it at once. `prune(30)` deletes the ones that ended 30
  days ago.
- **`MemoryTerminalStore`** is for tests.

For anything bigger, write a store on your database. It has four functions, and only
`replace` needs care: it swaps in a new version only while the stored one is still at the
revision it was made from, in one step. That is what makes an answer count once. This one
is for Postgres:

```sql
create table terminals (
  id text primary key, agent text not null, status text not null,
  work boolean not null, revision integer not null, terminal json not null
);
create index on terminals (agent, status);
create index on terminals (agent) where work;
```

```ts
import type { Pool } from "pg";
import { hasWork, type StoredTerminal, type TerminalFilter, type TerminalStore } from "glove-terminals";

export class PostgresTerminalStore implements TerminalStore {
  readonly identifier = "postgres";

  constructor(private readonly pool: Pool) {}

  async create(terminal: StoredTerminal) {
    const { id, agent, status, revision } = terminal;
    const { rowCount } = await this.pool.query(
      "insert into terminals (id, agent, status, work, revision, terminal) values ($1, $2, $3, $4, $5, $6) on conflict do nothing",
      [id, agent, status, hasWork(terminal), revision, JSON.stringify(terminal)]);
    return rowCount === 1;
  }

  async replace(terminal: StoredTerminal, from: number) {
    const { id, status, revision } = terminal;
    const { rowCount } = await this.pool.query(
      "update terminals set status = $2, work = $3, revision = $4, terminal = $5 where id = $1 and revision = $6",
      [id, status, hasWork(terminal), revision, JSON.stringify(terminal), from]);
    return rowCount === 1;
  }

  async get(id: string): Promise<StoredTerminal | null> {
    const { rows } = await this.pool.query("select terminal from terminals where id = $1", [id]);
    return rows[0]?.terminal ?? null;
  }

  async list({ agent, status, work }: TerminalFilter = {}): Promise<StoredTerminal[]> {
    const { rows } = await this.pool.query(
      "select terminal from terminals where ($1::text is null or agent = $1) and ($2::text is null or status = $2) and ($3::boolean is null or work = $3)",
      [agent ?? null, status ?? null, work ?? null]);
    return rows.map((row) => row.terminal);
  }
}
```

[`tests/store-contract.ts`](./tests/store-contract.ts) checks what a store has to do.

## Without a Glove agent, or in two processes

`createTerminals` is the same without an agent. You say how the agent is told, with `wake`
for an answer and `tell` for everything else, and how a button's call is made, with
`actions`:

```ts
import { createTerminals, equipAgent } from "glove-terminals";

const bare = createTerminals({
  store: kept,
  agent: "ada",
  link,
  wake: async (terminal, note) => { await queue.add({ agent: terminal.agent, note }); },
  tell: async (terminal, { id, note }) => { await queue.add({ agent: terminal.agent, id, note }); },
});
await bare.resume();
```

When `wake` or `tell` fails, it is called again later, and by another process if this one
stops. `equipAgent(glove, { terminals, link })` gives an agent the tools and reads its
replies, for when something else tells it of the answers.

The web handler needs only the six functions of `TerminalBackend`. If your web server runs apart
from your agents, write those six as requests to the process that has them.

The work can also be shared between processes that use the same store, for agents that start
only when there is something for them to do:

- The process that hears of the answers has `wake` and `tell`, and no `actions.run`. When a
  button has an action, the note says that it hasn't run yet. `actions.handOver` is called for
  a terminal that has such an action while other tabs still wait for their answer.
- The process that has the agent's tools has `actions.run`, and no `wake` or `tell`. It calls
  `makeCalls(id)` first, which makes each call once, and tells the agent `answerNote(terminal)`
  afterwards. `buttonCalls(glove)` gives you `actions` for an agent: its calls go through every
  check the agent's own go through, with the tap as the permission. One from outside never
  makes a call that needs permission.

When the work with the tools is stopped halfway:

- Give `signal` to `createTerminals` there. Once it aborts, the call that is being made hears of
  it, and no other one begins. Nobody knows then how far that call got, so it isn't made again,
  and the agent is told exactly that.
- A process that is killed can't say so. Another one takes over after 90 seconds of silence, or
  at once if you know better and call `giveUpCalls(id)`.
- The calls that still wait are owed all the same, since a press counts from the moment it is
  stored. The next process that calls `makeCalls(id)` makes them.

`glove-foundry` works like this, and so has all of it already: see
[how it splits the work](../glove-foundry/docs/terminals.md). A store that knows of changes
other processes make can say so with `watch`. Whoever has the terminal open then sees them at
once, and not two seconds later.

A server in front of the terminals has two helpers: `readActRequest(body)` gives what a client
sent, or `undefined` when that isn't a request, and `isUnknownTerminal(error)` says whether
something failed because there is no such terminal, also when the error came from another
process.

## Clients of your own

In React, use [your own components](#with-your-own-components). Everywhere else,
`glove-terminals/client` does the same work and says what there is to draw:

```ts
import { createTerminalClient, readTerminal } from "glove-terminals/client";

const shown = createTerminalClient({ url });
const stop = shown.subscribe(() => {
  const { state, title, tabs } = shown.getSnapshot();
  console.log(state, title);
  for (const button of tabs[0]?.buttons ?? []) console.log(button.label, button.disabled);
});
```

Every input in a snapshot has its value and a function that changes it, and every button
has `press()`. It reads the terminal and follows it while somebody listens, and `stop()`
ends that. `readTerminal(url)` reads one once and gives `undefined` for a link that is no
terminal, so an app can try any link it is about to show a preview of.

Without that package, a terminal is a request away:

```ts
import { OBJECT_TYPE, type ActReply, type ActRequest, type TerminalObject } from "glove-terminals";

const response = await fetch(url, { headers: { accept: `${OBJECT_TYPE}; present=card` } });
const terminal = await response.json() as TerminalObject;

/** `key` is new for each thing they do, and the same when it has to be sent again. */
async function press(tab: string, button: string, key: string): Promise<ActReply> {
  const body: ActRequest = { key, revision: terminal.revision, acts: [{ act: "tap", tab, button }] };
  const reply = await fetch(terminal.links.acts!, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return await reply.json() as ActReply;
}
```

A card arrives with its holes filled and its hidden parts gone, so it can be drawn as it
is. For a full screen, leave `present=card` out. The client then fills holes and runs
operations itself, so that the screen answers at once, and these functions do exactly what
the host does:

| Function | |
| --- | --- |
| `scopeOf(live)`, `fillText`, `fillValue`, `holds` | What a hole gives, and whether a `when` holds |
| `itemsOf(list, live)`, `itemScope` | The items of a list, and what a hole means in one |
| `runOperations`, `openLayer`, `closeLayer`, `firstStack` | What a tap does to the state and the open layers |
| `isBlank`, `readValue` | Whether an input is filled in, and rightly |
| `MarkerScanner`, `drawDraft` | Terminals in text that is still arriving |
| `readDraft`, `checkDocument`, `applyChange`, `describeProblems` | Reading, checking and changing a description |

None of them needs Node or storage. The [checklist](./docs/terminals.md#every-client) says
what every client has to do.

## What it doesn't do

- It works for the agent it is mounted on. Subagents have no terminals of their own, and
  one that writes a marker has written text.
- During a speech-to-speech call that holds the agent's turn, its owner's tap reaches the
  agent when the call ends. Everything else reaches it at once.
- The page shows a full screen as cards. It has no map.
- One tap can write to one cache, because two can't change as one.
