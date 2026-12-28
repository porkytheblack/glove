# Terminals, caches and the vault

> Read when an agent should give people a screen to answer on, keep records of its own, or use somebody's password or key. Also when something has to happen between the model and the tools: reply readers, tool call guards, calls that your own code makes.
>
> Part of the `glove` skill. Start from [SKILL.md](../SKILL.md) for the mental model and the primitives map.

In Foundry don't mount any of these by hand: `terminals`, `caches` and `vault` are fields of `defineAgent` (see the `glove-foundry` skill).

Terminals and caches are the successors to the display manager: a tool's `render` becomes a screen the agent describes, `pushAndWait` becomes an answer that starts a turn of its own, and what was in memory is in stores. The display stack still works next to them.

## Which one

| The need | Use | Not |
| --- | --- | --- |
| An answer while a tool waits, inside your own app | The display stack: `pushAndWait` | A terminal |
| An answer that may come hours later, on a phone, from somebody without your app, or from several people | A terminal | A tool that blocks |
| Invoices, bookings, tasks: many things of one kind that change | A cache | A note in memory, a JSON file |
| What the agent learned about a person | `glove-memory` | A cache |
| Data your product already stores | Your database, behind a tool | A cache |
| A password or key of a person, who should say yes to its use | `glove-vault` | A prompt, a tool argument, an env var |
| Your application's own API key | The tool's own code, or `credentials` in `glove-env-fetch` | `glove-vault` |

## Terminals: `glove-terminals`

A terminal is a screen an agent describes as plain data. It opens at a link, anybody with the link can answer it once, and the answer comes back to the conversation as a turn of its own. No code of the agent's runs in it.

```ts
import { createServer } from "node:http";
import { mountTerminals } from "glove-terminals";
import { FileTerminalStore } from "glove-terminals/file";
import { createTerminalHandler } from "glove-terminals/http";
import { nodeListener } from "glove-terminals/node";

const terminals = await mountTerminals(glove, {            // a built agent
  store: new FileTerminalStore({ directory: "./data/terminals" }),
  agent: "ada",
  shownAs: { name: "Ada", works_for: "Jo" },
  link: ({ token }) => `https://go.example.com/t/${token}`, // the only thing that opens it, so keep the whole token
});

const handle = createTerminalHandler({                      // (request: Request) => Promise<Response>
  terminals,
  access: async ({ request }) => {
    const person = await signedIn(request);                 // yours
    return { access: "full", ...(person ? { by: { ...person, outside: person.id !== "jo" } } : {}) };
  },
});
createServer(nodeListener(handle, { origin: "https://go.example.com" })).listen(8080);
```

- The model writes `<terminal>` … `</terminal>` (YAML) in its reply, each marker on a line of its own, or calls `glove_terminal_open`. The description never reaches a `text_delta`. A wrong one is told to the model in the same turn.
- `prime` (on unless you pass `false`) puts a guide to writing terminals in front of the agent's system prompt, and `unmount()` takes it out. To write the prompt yourself, pass `false` and put `terminalGuide()` where you want it.
- A document has `title`, `prompt?`, `tabs` (each with a `label`, `inputs` with `id`, `label` and `kind`, `buttons` with `id`, `label` and `value?`), and `rows` that come from a cache. Every tab is answered on its own.
- Tools: `glove_terminal_open`, `_update`, `_check`, `_answer`, one per template, and `_save` / `_icons` when `savedTemplates` / `icons` are given.
- Subscribers get `terminal_draft`, `terminal_dropped`, `terminal_opened` and `terminal_changed`. Show a saved conversation with `replyText(message, (part) => part.url)` from `glove-core`.
- **Who answered decides what it permits.** `by: { outside: false }` is the person the agent works for: their answer is their word. Anybody else's is information, spends no standing permission, and their press never runs a tool that needs permission.
- **`access`** is `full`, `reduced`, `sign_in` (with `signInUrl`) or `none`. Opening a link must change nothing, because chat apps open links to preview them.
- **A button's `action`** `{ tool, input }` calls one of the agent's tools through every check, at most once, with the owner's tap as permission. `describeAction` says in your words what it will do.
- **One agent, several people:** `meta: { conversation }` with `reaches: ({ meta }) => meta?.conversation === id`, or one of them could ask it about another's terminals.
- **A voice agent** gets `inReplies: false`: nobody reads what it writes, so it opens terminals with the tool only.
- Stores: `MemoryTerminalStore`, `FileTerminalStore`, or your own with a compare-and-set `replace` (`tests/store-contract.ts` in the package says what it has to do).
- React: the timeline has entries of kind `"terminal"`. Draw them with the app's own components: `const Terminal = createTerminalView({ Card, Button, Input, … })` from `glove-react/terminals` once, then `<Render renderTerminal={({ entry }) => <Terminal url={entry.url} draft={entry.draft} />} />`. Each part gets what it draws by name (`{ button }` with `label`, `press`, `disabled`; `{ input }` with `value`, `set`, `type`) plus `terminal` and `tab`; parts left out are plain elements with `data-terminal`. `useTerminal({ url, draft })` gives the same without parts.
- Without React: `createTerminalClient({ url })` from `glove-terminals/client` (`subscribe`, `getSnapshot`), and `readTerminal(url)`, which gives `undefined` for a link that is no terminal. An app on another origin than the links has to be in `origins` of `createTerminalHandler`.

## Caches: `glove-caches`

Tables the agent designs, for records that stay until somebody deletes them. Every write is checked against the design and happens whole or not at all.

```ts
import { mountCaches } from "glove-caches";
import { FileCacheStore } from "glove-caches/file";

const caches = mountCaches(glove, {
  store: new FileCacheStore({ directory: "./data/caches" }),
  agent: "shop",                                            // whose caches these are; one id per customer if their records are theirs
});

const paid = await caches.write({                           // the same from your code
  cache: "shop",
  key: "payment-8842",                                      // sent twice, written once
  write: [
    { op: "insert", table: "payments", row: { id: "P-8842", invoice: "INV-204", amount: 4200 } },
    { op: "update", table: "invoices", id: "INV-204", set: { status: "paid" }, if: { status: "unpaid" } },
  ],
});
const unpaid = await caches.query({ cache: "shop", query: "unpaid" });   // a saved query, or { sql: "select …" }
```

- Tools: `glove_cache_define`, `glove_cache_write`, `glove_cache_query`. An agent that should use tables and not design them gets `include: (tool) => tool.name !== "glove_cache_define"`, and your code calls `caches.define({ cache, version: 1, tables, queries })`.
- Field types: `text`, `number`, `integer`, `boolean`, `date`, `timestamp`, `json`; or `{ type, values?, default?, optional? }`. The key is `id` unless `key` names another field.
- `define`, `write` and `query` answer `{ ok: false, problems }` instead of throwing. `reason: "condition"` means an `if` no longer held: read the record again, never drop the `if`.
- Another design is the whole definition again with exactly the next `version`, and `steps` (`rename`, `convert`, `drop`) for records that are there.
- `caches.watch(listener)` hears every change this process makes. Hand the same `caches` to `mountTerminals` and open screens follow; pass `checkDesign: (design) => terminals.checkDesign(design)` so that a new design can't break one.
- The file store suits one machine and thousands of records. The README has a Postgres store to copy.

## The vault: `glove-vault`

The agent writes a reference, `{ "$vault": "vlt_…", "field": "password" }`, the owner allows the use, and a separate process puts the value in, only for the site or tool the item was saved for. The result comes back with the value taken out.

```ts
import { createVault, mountVault } from "glove-vault";
import { startExecutor } from "glove-vault/executor";
import { FileVaultStore } from "glove-vault/file";

const executor = await startExecutor({ folder: "./private/executor", keyService: true }); // a process of its own
const vault = createVault({ owner: "me", store: new FileVaultStore("./private/vault"), executor });

mountVault(glove, { access: vault, agent: { id: "helper", name: "Helper" }, ownerStarted: true });

vault.watch((event) => {
  if (event.type === "release.ask") void askTheOwner(event.release); // then vault.decide(id, { allow: "once" }, { id: "me", via: "app" })
});
```

- Tools: `glove_vault_list`, `glove_vault_save`, `glove_http_request` (unless `http: false`), and `glove_vault_sign` with `sign: true`.
- The answer to a question goes to `vault.decide`, from your own interface. A typed or spoken "yes" to the agent releases nothing.
- `once`, `task` (until `vault.endTask(task)`) or `always`. The last two count only for work the owner started, so leave `ownerStarted` out, or make it a function, when others can talk to the agent.
- A call waits `waitMs` (20 s). A later answer reaches the agent as an event.
- Saving happens on the owner's side: `sealSave` from `glove-vault/keyholder`, never through the agent.
- A tool of yours that takes a secret: `vaultTool({ …, accepts: { token: { kinds: ["secret"], destination: "tool" } }, handler: new URL("./send.js", import.meta.url) })`, given to `startExecutor` and `mountVault` alike. The handler is a JavaScript module that Node loads itself. `markTool({ name, server, accepts, handler })` marks a tool of somebody else's.
- **Websites.** Take the `sign_in` tool and its handler from the README of `glove-vault` ("An agent with a browser"): it types the password over CDP and marks the field with `data-vault` first. Set `hideWhile: "[data-vault]"` on `cdpBrowser` / `kuiperBrowser`, so the agent gets no picture or text of the page meanwhile. Cover the field in your own screenshots (Playwright `mask`), and turn off recordings and network logs.
- **Shell.** An agent with a shell under the same user can read the executor's folder. Pass `identity`, or give it no shell.

## Between the model and the tools

Three calls of `glove-core` that the packages above are built on. Use them before you wrap a subscriber, a tool or the executor.

```ts
// Take a part of what the agent writes out of its reply, before any subscriber hears of it.
const removeReader = builder.addReplyReader(reader);        // ReplyReader { begin({ request_id, continues }) → { text, end, settle, drop } }

// A rule for every tool call. After the actor's access, before the permission gate. A guard that throws refuses.
const removeGuard = builder.addToolCallGuard(({ tool, input, call }) =>
  tool.name === "send_email" && !insideOffice(input) ? { message: "Only to people in the office." } : undefined);

// One of the agent's tools, called by your code: a button, a job. Not saved in the conversation, and it waits for no turn.
const agent = builder.build();
const result = await agent.runToolCall?.(
  { name: "place_order", input: { item: "beans" }, uid: `press:${press.id}` },
  { approved: true, authority: { kind: "person", id: user.id }, retries: 0 },
);
```

- On a built agent the types make all three optional, because a wrapper may not pass them on: `agent.addReplyReader?.(reader)`. The builder always has the first two.

- A reader never gets the model's reasoning, a tool result, a subagent's words or a compaction summary. The saved message keeps the text as written, with `reply_parts`. `replyText(message, put?)` and `replyPieces(message)` give what people read.
- `text_delta` with `reasoning: true` is thought, not speech. Don't show it as the reply, and don't speak it.
- `approved: true` stands in for a permission nobody has given yet, never for a denied one. Give `retries: 0` to anything that must happen at most once: a tool that throws is run again otherwise.
- A guard sees the arguments as the model wrote them, before the schema has checked them.

Docs: https://glove.dterminal.net/docs/terminals · https://glove.dterminal.net/docs/caches · https://glove.dterminal.net/docs/vault · https://glove.dterminal.net/docs/core#reply-readers
