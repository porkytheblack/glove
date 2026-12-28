# glove-vault

Your agent can use a password, an API key or a signing key without seeing it. It writes a reference
such as `{ "$vault": "vlt_8Q2F" }` in a tool call. A separate process puts in the real value at the
last step, after the person allowed it, and only for the site or tool the item was saved for. In the
result, the agent reads `‹Shop key value›` where the value was.

Requests, tools of your own and signatures work this way out of the box. For signing in to websites,
[an agent with a browser](#an-agent-with-a-browser) shows a tool that types a password into a page.
The formats and rules are in [Vaults, a protocol for agents using secrets](docs/vaults.md).

```sh
pnpm add glove-vault glove-core
```

It needs Node 22 or later, and was tested on 22.18, 23.10 and 25.1. The parts for a browser need
only WebCrypto.

## Who can read what

| Part | Where it runs | What it can read |
| --- | --- | --- |
| Agent and vault | Your application's process | Titles, sites, the log, and items it can't open |
| Executor | A child process, from `startExecutor` | One value at a time, while it is used |
| Keyholder | The owner's device, or a key service next to the executor | The owner's items |

Your application's process only carries sealed values. It has no key that opens one.

In `glove-foundry`, `vault: true` on a definition mounts all of this. The runtime starts the
executor, keeps the vaults, and tells an agent how something ended that a person allowed late. See
[the vault in Foundry](../glove-foundry/docs/vault.md).

## One person, one computer

This path keeps the keys on the same computer as the agent. It is quick to set up, and your agent
can go on while you are away. It also means that whoever can read your files can open the vault. The
path [after this one](#keys-on-the-owners-devices) avoids that.

Four small programs. The first is shared by the others.

```ts
// vault.ts
import { createVault } from "glove-vault";
import { startExecutor } from "glove-vault/executor";
import { FileVaultStore } from "glove-vault/file";

export const owner = "me";
// A process of its own, the only one that holds a real value. `keyService` keeps your keys in its folder.
export const executor = await startExecutor({ folder: "./private/executor", keyService: true });
export const vault = createVault({ owner, store: new FileVaultStore("./private/vault"), executor });

export async function close() {
  await vault.close();
  await executor.close();
}
```

Run the second one once. A vault needs two ways in before it holds anything: here the key service,
and a recovery code on paper.

```ts
// setup.ts
import { createVaultKeys, newRecoveryCode } from "glove-vault/keyholder";
import { close, owner, vault } from "./vault.js";

const code = await newRecoveryCode();
const service = await vault.keyService();
const { keyholders, vault: opened } = await createVaultKeys(owner, [{ recovery: code }, { service: service! }]);
await vault.addKeyholder(keyholders);
opened.close();

console.log("Write this down and keep it away from this computer. It is shown once.\n");
console.log(`  ${code}\n`);
console.log("If you lose the folder ./private and this code, nobody can get your secrets back.");
await close();
```

Save a secret in a program that ends right after, never in the agent's own process.

```ts
// save.ts
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { sealSave, type ItemLabels } from "glove-vault/keyholder";
import { close, vault } from "./vault.js";

const terminal = createInterface({ input: process.stdin, output: process.stdout });
const title = await terminal.question("What is it called? ");
const site = await terminal.question("Which site is it for? ");
terminal.close();

// From here on, what is typed is not shown. Ask only after that, or the first letters could still appear.
const silent = new Writable({ write: (_text, _encoding, done) => done() });
const hidden = createInterface({ input: process.stdin, output: silent, terminal: true });
process.stdout.write("The secret, which stays hidden while you type: ");
const value = await hidden.question("");
hidden.close();

const labels: ItemLabels = { kind: "secret", title, binds: { origins: [site], tools: [] } };
const service = await vault.keyService();
const item = await vault.completeSave(await sealSave({ labels, values: { value } }, service!));
console.log(`\nSaved. It works on ${item.labels.binds.origins.join(", ")} and nowhere else.`);
await close();
```

Then the agent. The question it asks comes from your program, not from the model, and your answer
goes to the vault, not into the conversation. A "yes" in a chat never releases a secret, because the
agent or a web page could have written it.

```ts
// agent.ts
import { createInterface } from "node:readline/promises";
import { Glove } from "glove-core";
import { describeDestination, mountVault, type Release } from "glove-vault";
import { model } from "./model.js"; // Any model adapter, such as one from glove-core/models/providers.
import { close, owner, vault } from "./vault.js";

const agent = new Glove({
  model,
  systemPrompt: "You help one person with their orders.",
  compaction_config: { compaction_instructions: "Summarize the conversation." },
}).build();

mountVault(agent, {
  access: vault,
  agent: { id: "helper", name: "Helper" },
  ownerStarted: true, // Everything this agent is told here comes from its owner.
  waitMs: 200_000, // Longer than a question stays open. This agent has nothing else to do meanwhile.
});

const terminal = createInterface({ input: process.stdin, output: process.stdout });

async function ask({ id, agent_name, title, destination, purpose }: Release) {
  console.log(`\n${agent_name} wants to use "${title}" on ${describeDestination(destination)}.`);
  console.log(`Its reason, in its own words: ${purpose ?? "none"}`);
  const said = (await terminal.question("Allow it? (once / always / no) ")).trim();
  const decision = said === "once" || said === "always" ? { allow: said } as const : { decline: true } as const;
  await vault.decide(id, decision, { id: owner, via: "terminal" });
}

let asking = Promise.resolve(); // One question at a time.
vault.watch((event) => {
  if (event.type === "release.ask") asking = asking.then(() => ask(event.release)).catch(console.error);
});

const reply = await agent.processRequest(process.argv[2] ?? "What did I order last?");
console.log("messages" in reply ? reply.messages.at(-1)?.text : reply.text);
terminal.close();
await close();
```

```sh
npx tsx setup.ts
npx tsx save.ts
npx tsx agent.ts "What did I order last? Use my shop key."
```

The agent now has three tools:

| Tool | What it does |
| --- | --- |
| `glove_vault_list` | Lists titles, sites and fields. Never a value, and nothing worked out from one |
| `glove_vault_save` | Asks the person to save a secret it needs. It never takes the secret itself |
| `glove_http_request` | Sends a request, with references in the headers or the body |

`glove_http_request` also works without a secret, and it reaches every public site. Pass
`http: false` if this agent shouldn't have it.

**When the agent asks for a secret.** `vault.saves()` lists what it asked for, and `vault.watch`
tells you when (`save.asked`). Show the title and above all the sites, because the agent suggested
them and may have been misled. Then pass the request's `id` and `labels` to `sealSave`, with the
value. For a login the value is called `password`. `vault.declineSave(id)` says no.

**While a question is open.** A call waits 20 seconds for the answer, or as long as `waitMs` says.
After that the agent hears that the person was asked, and goes on with other work. It is told later
how the call ended, even when its process was started again in between, as long as its own
conversation was kept. The program above ends with its first reply, so it waits instead.

**When nobody keeps the agent in memory.** A server opens a conversation when there is something to
do in it. Pass `context` to `mountVault`, such as `{ conversation: id }`. What the agent was told to
wait for then stays in `vault.untold()`, with that context, whichever program made the call. Look
there after a start and after each `call.settled` and `save.closed`. Open the agent of that
conversation again, pass the entry to `tell` of its mount, and then say `vault.told(id)`. A host that
puts such news to its agents in its own way takes the words from `outcomeText(entry)`, and mounts the
vault with `catchUp: false`, so that nobody else tells them. One with many vaults needs to watch only
those where `vault.awaited()` lists something.

**Allowing something for good.** `always` makes a grant for the same agent, item, field and site.
`vault.grants()` lists them and `vault.deleteGrant(id)` ends one. With a `task` in `mountVault` you
can also allow something for the rest of a task, until you call `vault.endTask(task)`.

**Who started the work.** A grant counts only for work the owner started, so that a stranger's email
can't spend it. In a turn that an event started or joined, the person is asked again, even with
`ownerStarted: true`. If other people can talk to your agent too, leave `ownerStarted` out and give
Glove an `actor`, or pass a function that decides for each call.

**Losing the folder.** Back up `./private/vault`, and leave `./private/executor` out: a backup with
both can open everything. When the executor's folder is lost, your recovery code lets a new key
service in.

```ts
// recover.ts
import { createInterface } from "node:readline/promises";
import { unlockVault } from "glove-vault/keyholder";
import { close, owner, vault } from "./vault.js";

const terminal = createInterface({ input: process.stdin, output: process.stdout });
const code = await terminal.question("Your recovery code: ");
terminal.close();

const keyholders = await vault.keyholders();
const paper = keyholders.find((keyholder) => keyholder.kind === "recovery");
const lost = keyholders.filter((keyholder) => keyholder.kind === "service").map((keyholder) => keyholder.id);
const opened = await unlockVault(owner, paper!, { recovery: code });
const { removal } = await opened.removeKeyholder({
  remove: lost, keyholders, items: await vault.items(), add: [{ service: (await vault.keyService())! }],
});
await vault.removeKeyholder(removal);
opened.close();
console.log("The new key service can open your vault, and the old one can't.");
await close();
```

## Keys on the owner's devices

Here nobody but the owner's devices can open an item. Your server keeps what they sealed, and the
executor gets only the values that one call needs, sealed to keys that exist only for that call.
This is the path for an application with more than one person in it.

On the server, leave `keyService` out. All owners share the executor and the store, and each has a
vault object.

```ts
// server.ts
import { createVault, type Vault } from "glove-vault";
import { startExecutor } from "glove-vault/executor";
import { FileVaultStore } from "glove-vault/file";

export const executor = await startExecutor({ folder: "./private/executor" });
const store = new FileVaultStore("./private/vaults");
const vaults = new Map<string, Vault>();

export function vaultOf(owner: string): Vault {
  let vault = vaults.get(owner);
  if (!vault) vaults.set(owner, vault = createVault({ owner, store, executor }));
  return vault;
}
```

Then let the owner's devices reach their vault, behind your own sign-in. `createVaultHandler` passes
on what an owner does, and nothing that belongs to the agent's side.

```ts
// route.ts
import { createVaultHandler } from "glove-vault/http";
import { currentUser } from "./auth.js"; // Yours: who is signed in, from the request.
import { vaultOf } from "./server.js";

const handle = createVaultHandler({
  async access(request) {
    const user = await currentUser(request);
    return user ? { vault: vaultOf(user.id), by: { id: user.id } } : undefined;
  },
});
export { handle as GET, handle as POST };
```

In Next.js this file is `app/api/vault/[[...path]]/route.ts`, and every server that speaks web
requests and responses can call `handle`. It answers pages of your own site only. Name other sites of
yours in `origins`. It logs nothing, and neither should your server: never log the bodies.

On the device, `createVaultClient` has the same methods again, and `glove-vault/keyholder` does the
rest. Both load nothing else, and need only what a browser has.

```ts
// device.ts
import { createVaultClient } from "glove-vault/http";
import {
  createDeviceKey, createVaultKeys, newRecoveryCode, unlockVault, type Grant, type Release, type UnlockedVault,
} from "glove-vault/keyholder";
import { show, storage } from "./app.js"; // Yours: the screens, and IndexedDB.

export const server = createVaultClient({ url: "/api/vault" });

/** The first visit. */
export async function makeVault(owner: string, name: string): Promise<UnlockedVault> {
  const device = await createDeviceKey(name);
  const code = await newRecoveryCode();
  // Read once, then remembered. From now on this device refuses any other executor.
  const executors = [await server.executorKey()];
  const { keyholders, vault } = await createVaultKeys(owner, [{ device }, { recovery: code }], { executors });
  // Before anything is saved, say that without a device and without this code nobody can get the secrets back.
  await show.recoveryCode(code);
  // IndexedDB keeps the device's private keys without letting any script read them.
  await storage.write({ device, ...await vault.memory(keyholders) });
  await server.addKeyholder(keyholders);
  return vault;
}

/** Every visit after that. */
export async function openVault(owner: string): Promise<UnlockedVault> {
  const { device, ...memory } = await storage.read();
  const own = (await server.keyholders()).find((keyholder) => keyholder.id === device.id);
  if (!own) throw new Error("This device was removed.");
  const vault = await unlockVault(owner, own, { device }, memory);
  await remember(vault);
  return vault;
}

/** Keep who is in the vault now. The vault itself tells them from any that the server might make up. */
export async function remember(vault: UnlockedVault) {
  const { device } = await storage.read();
  await storage.write({ device, ...await vault.memory(await server.keyholders()) });
}

export async function saveLogin(vault: UnlockedVault, title: string, site: string, username: string, password: string) {
  const labels = { kind: "login", title, username, binds: { origins: [site], tools: [] } } as const;
  await server.putItem(await vault.sealItem({ labels, values: { password } }));
}

/** For each `release.ask` event, and for each of the `asks` in an `open` event. */
export async function answerRelease(vault: UnlockedVault, release: Release, grant?: Grant) {
  const item = await server.item(release.item);
  if (grant) {
    // The owner allowed this for good. The device checks that for itself, and asks when it isn't so.
    const answer = await vault.allowByGrant(release, item, grant, await server.keyholders()).catch(() => undefined);
    if (answer) return server.answer(answer);
  }
  // Throws when the item or the release is not what the server says it is.
  const prompt = await vault.review(release, item);
  const said = await show.prompt(prompt); // Its agent, title and where, and its purpose as the agent's own words.
  if (said === "no") return server.answer(await vault.decline(release, "tap"));
  const { answer, grant: made } = await vault.allow(release, item, { via: "tap", ...(said === "once" ? {} : { remember: said }) });
  const answered = await server.answer(answer);
  if (made) await server.putGrant(made);
  return answered;
}
```

`server.watch(listener, { open: true })` tells the device what there is to answer. Its first event is
`open`, with everything that waits, and it comes again after the connection was gone for a while. Take
a question off the screen when it isn't in there, and when `release.changed` says that somebody else
answered it or that its time ran out. For devices that aren't open, send a push message from
`vault.watch` on the server.

More devices, and fewer. Both screens show a code made from the keys of both devices, and the person
compares them. That catches a server that puts in a key of its own.

```ts
// devices.ts
import { createDeviceKey, newRecoveryCode, pairingCode, type DeviceCard, type UnlockedVault } from "glove-vault/keyholder";
import { askToJoin, show, storage } from "./app.js";
import { remember, server } from "./device.js";

/** On the new device. Once it was let in, `openVault` works here too. */
export async function join(name: string) {
  const device = await createDeviceKey(name);
  const { open: _open, sign: _sign, ...card } = device; // The private halves stay here.
  const other = await askToJoin(card); // Yours: it gives back the card of the device that is asked.
  if (!await show.sameCode(await pairingCode(device, other))) return;
  // This device now believes the other one, and later whoever that one let in.
  await storage.write({ device, executors: [await server.executorKey()], trusted: { [other.id]: other.signing_key } });
}

/** On a device that is in already, with the card of the new one. */
export async function letIn(vault: UnlockedVault, card: DeviceCard) {
  const { device } = await storage.read();
  if (!await show.sameCode(await pairingCode(device, card))) return;
  await server.addKeyholder(await vault.addKeyholder({ device: card }));
  await remember(vault);
}

/** Suggest changing the passwords that matter most as well: the lost device may have kept what it could open. */
export async function removeDevice(vault: UnlockedVault, id: string): Promise<UnlockedVault> {
  // The vault gets a new key. The old recovery code isn't here to be locked again, so there is a new one.
  const code = await newRecoveryCode();
  const { removal, vault: next } = await vault.removeKeyholder({
    remove: [id], add: [{ recovery: code }], keyholders: await server.keyholders(), items: await server.items(),
  });
  await show.recoveryCode(code);
  await server.removeKeyholder(removal);
  await remember(next);
  return next;
}
```

A passkey can be a way in as well, on the web and in a native app: `{ passkey: { name, prf } }`, and
`{ prf }` to open the vault again. `prf` is what the passkey gives back for the PRF extension at a
real sign-in. Some passkey managers say they support it and give back nothing. The package then
refuses with `bad_keyholder`, so offer another way in. Keep what `vault.memory` gives in that
browser too, and pass it to `unlockVault`.

A device answers only while it is open, and a question stays open for three minutes. If your agents
have to work with nobody around, add the key service as another way in:
`{ service: await vault.keyService() }`. Then your server can open the vaults too.

## Tools of your own

Declare the tool once and give it to both sides. The agent sees the declaration. The executor runs
the handler, with the real value in the arguments.

```ts
// tools.ts
import { vaultTool } from "glove-vault";
import { z } from "zod";

export const sendText = vaultTool({
  name: "send_text",
  description: "Send a text message to a phone.",
  inputSchema: z.object({ token: z.string(), to: z.string(), text: z.string() }),
  accepts: { token: { kinds: ["secret"], destination: "tool" } },
  handler: new URL("./send-text.js", import.meta.url),
});
```

```js
// send-text.js
export default async function sendText({ token, to, text }, { signal }) {
  const response = await fetch("https://texts.example/v1/messages", {
    method: "POST", signal, body: JSON.stringify({ to, text }),
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  });
  return { sent: response.ok };
}
```

```ts
startExecutor({ folder: "./private/executor", tools: [sendText] });
mountVault(agent, { access: vault, agent: { id: "helper" }, tools: [sendText] });
```

An item has to be saved for the tool by name: `binds: { origins: [], tools: ["send_text"] }`. When
the agent chooses where the value goes, name the argument with the address instead of `"tool"`, for
example `destination: "url"`. Then the address must be one the item was saved for.

- Node loads the handler itself, with no bundler and no `tsx`. Files that it imports or reads have
  to be listed in `read`, or the executor doesn't start.
- A reference in an argument that isn't in `accepts` is refused, for every tool the agent has.
- So is one in a call that a program of the agent makes, for example from code in a REPL. The program
  may pass on what it read on a page. The agent has to make that call itself.
- For a tool of somebody else's, such as one from an MCP server, `markTool` adds the marks by name.
  Calls with a reference go to your handler, which makes the same call from the executor. `server`
  says who gets the value, and the person's prompt names it.
- A handler gets real values. Read its code and its dependencies the way you would read code that
  takes passwords.

**Signing.** Pass `sign: true` for `glove_vault_sign`. Save an item of the kind `key` with
`private_key` from `newSigningKey()`, bound to that tool. The agent gets the signature, and the key
never leaves the keyholder. Ed25519 and ES256 work. Show the person what will be signed: on a device
that is `signs` in what `review` returns, and in your own program `textToSign(release)`. Both write
out characters that nobody would see. When there is no text, the data isn't text: say so.

## An agent with a browser

A sign-in page needs the real password typed into it. Give the agent a tool for that. Its handler
runs in the executor, connects to the browser the agent uses, and types there. The agent opens the
page and fills in the username with its browser as usual, then calls this:

```ts
// sign-in.ts
import { vaultTool } from "glove-vault";
import { z } from "zod";

export const signIn = vaultTool({
  name: "sign_in",
  description: "Type a saved password into the page that is open in your browser, and send the form. Fill in the username first.",
  inputSchema: z.object({ page: z.string().describe("The address of the page"), password: z.string() }),
  accepts: { password: { kinds: ["login"], destination: "page" } },
  handler: new URL("./type-password.js", import.meta.url),
});
```

`destination: "page"` means that the password must have been saved for the site in `page`, and that
the person's prompt names that site. The handler makes sure the browser is really there:

```js
// type-password.js
const BROWSER = "http://127.0.0.1:9222"; // Chrome's debugging address. Only your own programs should reach it.
const FIELD = "input[type=password]";
// Everything a picture or a page's text could show, the content of its fields included.
const VISIBLE = `[location.href, document.title, document.body.innerText,
  ...[...document.querySelectorAll("input, textarea")].map((field) => field.value)].join("\n")`;
const EMPTY = `for (const field of document.querySelectorAll("${FIELD}, [data-vault]")) field.value = ""`;
const UNMARK = `for (const field of document.querySelectorAll("[data-vault]")) field.removeAttribute("data-vault")`;

export default async function typePassword({ page, password }, { signal }) {
  const { origin } = new URL(page);
  const tabs = await (await fetch(`${BROWSER}/json/list`, { signal })).json();
  const tab = tabs.find(({ type, url }) => type === "page" && URL.canParse(url) && new URL(url).origin === origin);
  if (!tab) throw new Error(`Open a page of ${origin} first.`);

  const { send, close } = await connect(tab.webSocketDebuggerUrl);
  const shows = async () => {
    const { result } = await send("Runtime.evaluate", { expression: VISIBLE });
    return typeof result.value !== "string" || result.value.includes(password);
  };
  try {
    // The page as the browser has it now, and a field of the page itself, never one in a frame of another site.
    const { root } = await send("DOM.getDocument", { depth: 0 });
    if (new URL(root.documentURL).origin !== origin) throw new Error("The page changed.");
    const { nodeId } = await send("DOM.querySelector", { nodeId: root.nodeId, selector: FIELD });
    if (!nodeId) throw new Error("There is no password field on the page.");
    await send("DOM.focus", { nodeId });

    // From here on, whoever takes pictures of this page can tell that there is something to hide.
    // This fails when the browser has left the page in the meantime, and then nothing is typed.
    await send("DOM.setAttributeValue", { nodeId, name: "data-vault", value: "" });
    // Typed as a person would, so that the password is in no script.
    await send("Input.insertText", { text: password });
    const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
    await send("Input.dispatchKeyEvent", { type: "keyDown", text: "\r", ...enter });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...enter });

    // The agent may look again once the password is nowhere on the page.
    for (let tries = 0; tries < 40; tries++) {
      await new Promise((done) => setTimeout(done, 250));
      if (await shows().catch(() => true)) continue;
      await send("Runtime.evaluate", { expression: UNMARK });
      return { typed: true };
    }
    await send("Runtime.evaluate", { expression: EMPTY });
    if (await shows()) {
      await send("Page.close");
      return { typed: true, note: "The page went on showing the password, so it was closed." };
    }
    await send("Runtime.evaluate", { expression: UNMARK });
    return { typed: true, note: "The page didn't move on. Its password field is empty again." };
  } finally {
    close();
  }
}

async function connect(url) {
  const socket = new WebSocket(url);
  const waiting = new Map();
  await new Promise((done, failed) => {
    socket.onopen = done;
    socket.onerror = () => failed(new Error("The browser can't be reached."));
  });
  socket.onclose = () => { for (const { failed } of waiting.values()) failed(new Error("The page was closed.")); };
  socket.onmessage = ({ data }) => {
    const { id, result, error } = JSON.parse(data);
    if (error) waiting.get(id)?.failed(new Error(error.message));
    else waiting.get(id)?.done(result);
    waiting.delete(id);
  };
  let last = 0;
  const send = (method, params = {}) => new Promise((done, failed) => {
    waiting.set(++last, { done, failed });
    socket.send(JSON.stringify({ id: last, method, params }));
  });
  return { send, close: () => socket.close() };
}
```

Give `signIn` to `startExecutor` and to `mountVault`, like any tool of your own.

**Hide the page while it is used.** While the password is on the page, a screenshot can show it, and
so can the page's text: `browser.observe` returns what is in a password field. The process that runs
the browser can tell when that is, because the handler marks the field with `data-vault` before it
types, and takes the mark away once the password is gone. Glove's browsers have an option for it,
`cdpBrowser` as well as `kuiperBrowser`:

```ts
const adapter = cdpBrowser({ sessions, hideWhile: "[data-vault]" });
mountBrowser(agent, { adapter });
```

The agent then gets nothing from the page while the mark is there, and is told to look again soon.

**Cover the field in other pictures.** For a live view, a recording, or a browser you run yourself,
cover what was filled in. The mark stays when somebody presses "show password". With Playwright:

```ts
await page.screenshot({ mask: [page.locator("[data-vault], input[type=password]")] });
```

A cover hides the field, not every place where a page can repeat what was typed. These help with the
rest:

- Turn off video, network and console logs while a password is used. The sign-in request holds it.
- Don't let the agent run scripts of its own in pages it signs in to (`allowEvaluate`). A script can
  read a field and change the value so that no search finds it.
- After the sign-in, the browser's cookies open the account as well as the password does. Keep a saved
  browser profile as carefully as the vault, or delete it when the task ends.
- For an account that matters most, hand the browser to the person for the sign-in (`handOff`), or use
  an API key and `glove_http_request`.

## What this doesn't protect against

- **A shell on the same user account.** If your agent can run commands as the user who runs the
  executor, it can read `./private/executor`. With the key service, that file opens the vault.
  Without it, the file lets somebody pass for the executor and ask the person for a value. Give the
  executor another user with `identity`, or don't give that agent a shell.
- **The site or tool that gets the value.** It can keep it, and so can every script on it.
- **What the agent does there.** The vault checks where a value goes, not what it does. An agent
  that was tricked could post your key on a public page of the very site it is for. A session token
  in the body of a login's answer reaches the agent too. Cookies don't.
- **A value in disguise.** Exact copies and common encodings are taken out of results. A site that
  shows a part of the value, its length, or some other form of it, shows that to the agent. An agent
  that can make a site repeat a text can also test its guesses there.
- **The moment of use.** The executor holds the real value for a short time. Node can't wipe a text
  or a key object from memory, and can't turn off swap or crash dumps.
- **Your handlers.** They run in the process that holds the values. With `keyService: true` they
  could also read the owners' keys from its folder, which `startKeyService` avoids. Before Node 25
  nothing limits which hosts they reach. From 25 on, Node allows all of them or none.
- **Your server, when somebody else controls it.** With a key service they can approve releases
  themselves. With keys on the devices they have to ask. But a person can be tricked into a yes, and
  a grant says yes by itself, because it is your server that says which agent asks and who started
  the work. When the executor has no `identity` of its own, they can also take its key, pass for it,
  and receive what is allowed.
- **What only your server can tell a device.** It can hide items, show an older version of one with
  the sites it had then, or go on using a grant that you removed. A new device also believes the
  executor's key it is given. Somebody who has a removed device as well can go on showing the old
  vault wherever nobody heard of the removal: on a device that wasn't opened since, or in a new
  browser with a passkey. A web application's code comes from that server too, and could be changed
  to steal keys.
- **People who allow everything, and secrets that were said in a chat.** The model has read those
  already.

Three smaller limits: the list of shared endings such as `co.uk` and `github.io` is short, so pass
`isSharedSuffix` if you have the full list. The size of a sealed item shows roughly how long the
value is to whoever reads the store. And nothing here warns about unusual use: `vault.watch` and
`vault.log()` have what you need for that.

## Which package for which secret

| The secret | Use |
| --- | --- |
| Belongs to a person, who should say yes | `glove-vault` |
| Your application's own API key, for scripts in a working environment | `credentials` in `glove-env-fetch`. A script names a credential, and your process adds the header for one exact site |
| Settings that scripts look up by name, in a store you already have | `glove-env-secret` |

The other two are simpler. They ask nobody, and your application's process holds the values. That is
fine for a key that is in its configuration anyway.

## Settings

`startExecutor`:

| Option | What it is for | Default |
| --- | --- | --- |
| `folder` | Its own folder, for its keys. Made for you, and refused when others can read it | Required |
| `keyService` | Hold the owners' keys here too | `false` |
| `tools`, `read` | Your tools, and files their handlers read | None |
| `http.privateOrigins` | Sites on your own network it may reach, such as `https://nas.home.example` | None |
| `http.timeoutMs`, `http.maxResponse`, `http.ca` | Limits for a request, and certificates to trust as well | 30 s, 200,000 characters, none |
| `toolTimeoutMs` | For one call of your own tools | 60 s |
| `windowMs` | How long a question stays open | 3 min |
| `keyholders` | Keyholders to trust from the start, instead of the first ones it sees | None |
| `identity` | Run as another operating-system user | Yours |
| `testing` | Accept `http://localhost`. Pass it to `createVault` too | `false` |

`createVault` also takes `onError`, for problems that nobody waits for, such as a wrong answer from
a device. Without it they are printed on the console. None of them holds a value.

`startKeyService` puts the key service in a process of its own, apart from the handlers. Give what
it returns to `createVault` as `keyService`.

`mountVault` gives an agent all of its tools. `http: false` leaves out the requests, `sign: true`
adds signing, and `withhold: (tool) => tool === "glove_vault_save"` keeps single ones from it.

A vault can also live in another process or on another machine. `mountVault` needs only `list`,
`requestSave` and `call` from it, and `tell` passes its events on. The owner's part goes over HTTP,
as above. A program of yours that passes on what somebody did in another place sends who it was with
`decide`, and its server takes that when `access` returns `by: "as sent"`. For a store of your own,
implement `VaultStore` and run `vaultStoreChecks` against it:

```ts
import { vaultStoreChecks } from "glove-vault";

for (const { name, run } of vaultStoreChecks) {
  test(name, async () => run({ store: await openMyStore(), other: await openTheSameStoreAgain() }));
}
```

Several programs can share a `FileVaultStore` folder and an executor's folder. Each starts its own
executor. If one of them stops, the questions it had open expire. After a crash that takes up to 15
seconds, and a yes in that time comes to nothing. The same tool call never uses a secret twice.
