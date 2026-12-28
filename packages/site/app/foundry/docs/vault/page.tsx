import Link from "next/link";
import { CodeBlock } from "@/components/code-block";

export const metadata = {
  title: "Vault",
  description:
    "Agents use people's passwords and keys without seeing them. Foundry keeps a vault for everybody its agents work for, and tells the conversation what became of a call, however long the answer took.",
};

const README = "https://github.com/porkytheblack/glove/blob/main/packages/glove-vault/README.md";

export default function FoundryVaultPage() {
  return (
    <article className="docs-content">
      <span className="foundry-doc-kicker">Connect &amp; automate / Vault</span>
      <h1>Vault</h1>
      <p className="blog-lede">
        With a <Link href="/docs/vault">vault</Link>, an agent uses a person&apos;s password or
        API key by reference and never sees the value. Foundry keeps one for everybody its
        agents work for. A run asks, the person answers in your app, and the conversation is
        told what became of it, even when the answer comes long after the run has ended.
      </p>

      <h2 id="setup">Turn it on</h2>
      <CodeBlock filename="foundry.application.ts" language="typescript" code={`import { defineApplication, FileFoundryDataAdapter, FileVaultStore } from "glove-foundry";
import { Effect } from "effect";

export default defineApplication({
  name: "assistant",
  data: new FileFoundryDataAdapter({ file: "./data/foundry.json" }),
  vault: {
    store: new FileVaultStore("./private/vaults"),              // what people sealed
    executor: { folder: "./private/executor", keyService: true }, // the one process that holds a real value
  },
  // Whose vault an agent uses, in your app's own ids. Its workspace id when left out.
  owner: ({ context }) => String(context.userId),
  // Without this, Foundry serves no vault over HTTP.
  requestAuthorization: {
    identifier: "app",
    authorize: ({ authorization }) => Effect.succeed(authorization === \`Bearer \${process.env.FOUNDRY_API_TOKEN}\`),
  },
});`} />
      <CodeBlock filename="agents/assistant/agent.ts" language="typescript" code={`export default defineAgent({
  description: "Helps one person with their orders",
  // model, store, systemPrompt: as for any agent
  vault: true,
});`} />
      <p>
        The agent gets <code>glove_vault_list</code>, <code>glove_vault_save</code> and{" "}
        <code>glove_http_request</code>. Foundry starts the executor with the runtime and closes
        it at the end. No run ever holds a value, and neither does the runtime.
      </p>
      <p>
        <code>keyService: true</code> keeps the keys in the executor&apos;s folder, so agents can
        go on while nobody&apos;s phone is open. It also means that you can open the vaults, and
        you have to say so. Leave it out, and only the{" "}
        <a href={`${README}#keys-on-the-owners-devices`} target="_blank" rel="noopener noreferrer">owner&apos;s devices</a>{" "}
        can.
      </p>

      <h2 id="owner">The person&apos;s side</h2>
      <p>
        Your application puts each person&apos;s vault behind its own sign-in.{" "}
        <code>client.vault(owner)</code> is what <code>createVaultHandler</code> passes on:
      </p>
      <CodeBlock filename="app/api/vault/[[...path]]/route.ts" language="typescript" code={`import { createFoundryClient } from "glove-foundry/client";
import { createVaultHandler } from "glove-vault/http";

const foundry = createFoundryClient({
  baseUrl: process.env.FOUNDRY_URL!,
  authorization: {
    identifier: "app",
    headers: () => ({ authorization: \`Bearer \${process.env.FOUNDRY_API_TOKEN}\` }),
  },
});

const handle = createVaultHandler({
  async access(request) {
    const user = await currentUser(request); // yours
    return user ? { vault: foundry.vault(user.id), by: { id: user.id } } : undefined;
  },
});
export { handle as GET, handle as POST };`} />
      <p>
        In the browser, <code>createVaultClient</code> has the same methods again. A vault needs
        two ways in before it holds anything, here the key service and a recovery code on paper.
        What people save is sealed in their browser, so your server never sees it:
      </p>
      <CodeBlock filename="vault-screen.ts" language="typescript" code={`import { createVaultClient } from "glove-vault/http";
import { createVaultKeys, describeDestination, newRecoveryCode, sealSave } from "glove-vault/keyholder";

const vault = createVaultClient({ url: "/api/vault" });

/** Once for each person. */
export async function setUp(owner: string) {
  const code = await newRecoveryCode();
  const service = await vault.keyService();
  const { keyholders, vault: opened } = await createVaultKeys(owner, [{ recovery: code }, { service: service! }]);
  await vault.addKeyholder(keyholders);
  opened.close();
  return code; // Show it once. They keep it on paper.
}

export async function save(title: string, site: string, value: string) {
  const labels = { kind: "secret", title, binds: { origins: [site], tools: [] } } as const;
  await vault.completeSave(await sealSave({ labels, values: { value } }, (await vault.keyService())!));
}

/** Ask what agents want to use. It begins with everything that waits already. */
export const stop = vault.watch(async (event) => {
  const asks = event.type === "open" ? event.asks : event.type === "release.ask" ? [event] : [];
  for (const { release } of asks) {
    const answer = await ask({                                       // yours: a dialog with these four
      agent: release.agent_name,
      item: release.title,
      where: describeDestination(release.destination),
      why: release.purpose,                                          // the agent's own words
    });
    await vault.decide(release.id, answer ? { allow: answer } : { decline: true }, { id: "me", via: "web" });
  }
}, { open: true });`} />
      <ul>
        <li>
          An answer is <code>once</code>, <code>task</code> or <code>always</code>, or a no.
          Who gave it is what your server says in <code>by</code>, whatever the page sends.
        </li>
        <li>
          A question stays open for three minutes. To reach somebody whose page is closed, watch
          on the server with <code>foundry.vault(owner).watch(…)</code> and send them a message.
        </li>
        <li>
          An application in the runtime&apos;s own process uses{" "}
          <code>runtime.vault(owner)</code>. It is the same, without HTTP and without{" "}
          <code>requestAuthorization</code>.
        </li>
        <li>
          <strong>
            These are not <Link href="/foundry/docs/approvals">approvals</Link>.
          </strong>{" "}
          Approving a tool call says that the call may run. It never releases a secret, and a
          &ldquo;yes&rdquo; in the chat doesn&apos;t either.
        </li>
      </ul>

      <h2 id="late">When the person takes long</h2>
      <p>
        A call waits <code>waitMs</code>, 20 seconds unless you say otherwise. Then the agent
        hears that the person was asked, and goes on with other work or ends its turn. When the
        call has ended, with an answer or without one, the conversation hears of it: in a run
        that is going on, or in a new one with{" "}
        <code>{'request.source.kind === "vault"'}</code>. That holds after a restart too. A saved
        secret the agent had asked for is told the same way.
      </p>

      <h2 id="standing">What a standing yes covers</h2>
      <p>
        <code>task</code> and <code>always</code> count only for work the owner started, so that
        a stranger&apos;s message can&apos;t spend them. Foundry knows what led to every run:
      </p>
      <table>
        <thead><tr><th>What began the work</th><th>A standing yes</th></tr></thead>
        <tbody>
          <tr><td>A message in your own app</td><td>Counts, unless you name another <code>sender</code></td></tr>
          <tr><td>A message on a channel</td><td>Counts only when <Link href="/foundry/docs/approvals#who-wrote"><code>sender</code></Link> says that the owner wrote it</td></tr>
          <tr><td>A schedule</td><td>Counts, unless somebody from outside had a part in setting it up or changing it</td></tr>
          <tr><td>An event, a webhook, an answer on a terminal by somebody else, an agent of another person</td><td>They are asked again</td></tr>
          <tr><td>Work that was handed on, to a delegate or a new run</td><td>As for the work it came from</td></tr>
          <tr><td>A <Link href="/foundry/docs/multiplayer">child instance</Link></td><td>They are asked every time</td></tr>
        </tbody>
      </table>
      <p>
        <code>task</code> lasts as long as anything that the message led to is still going: its
        run, delegated work, an approval that waits. When all of it is over, so is the
        permission.
      </p>

      <h2 id="tools">Tools of your own</h2>
      <p>
        Declare a tool that takes a secret with <code>vaultTool</code>, and list it on the agent.
        The executor runs its handler, with the real value in the arguments:
      </p>
      <CodeBlock filename="agents/assistant/tools.ts" language="typescript" code={`import { markTool, vaultTool } from "glove-foundry";
import { z } from "zod";

export const sendText = vaultTool({
  name: "send_text",
  description: "Send a text message to a phone.",
  inputSchema: z.object({ token: z.string(), to: z.string(), text: z.string() }),
  accepts: { token: { kinds: ["secret"], destination: "tool" } },
  handler: new URL("./send-text.mjs", import.meta.url),
});

/** A tool the agent has already, from an app or an MCP server. */
export const createTicket = markTool({
  name: "create_ticket",
  server: "the help desk",                                       // the person reads who gets the value
  accepts: { api_key: { kinds: ["secret"], destination: "tool" } },
  handler: new URL("./create-ticket.mjs", import.meta.url),
});`} />
      <CodeBlock language="typescript" code={`defineAgent({
  // …
  vault: { tools: [sendText, createTicket], waitMs: 60_000 },
});`} />
      <ul>
        <li>
          Node loads a handler itself, with no bundler and no <code>tsx</code>, so write it as{" "}
          <code>.mjs</code> or <code>.js</code>.
        </li>
        <li>
          When <code>vault</code> is a function that picks tools for each instance, list all of
          them in <code>vault.tools</code> of the application as well. The executor loads them
          when it starts.
        </li>
        <li>
          Tools that <code>configure</code> adds can&apos;t be marked, because the vault is
          mounted before it. A marked tool that the run doesn&apos;t have is named in{" "}
          <code>agent.foundry.vault.tools.missing</code>.
        </li>
        <li>
          Code the agent runs in a <Link href="/foundry/docs/working-environments">REPL</Link>{" "}
          can&apos;t use a reference. It may pass on a text it read somewhere. The agent makes
          that call itself.
        </li>
      </ul>

      <h2 id="options">Options</h2>
      <p>
        On the application, <code>vault</code> takes:
      </p>
      <table>
        <thead><tr><th>Option</th><th>What it is for</th></tr></thead>
        <tbody>
          <tr><td style={{ whiteSpace: "nowrap" }}><code>store</code></td><td>Sealed items, grants and the log. Stores that keep them in memory are refused</td></tr>
          <tr><td style={{ whiteSpace: "nowrap" }}><code>executor</code></td><td>What <code>startExecutor</code> takes: <code>folder</code>, <code>keyService</code>, <code>http.privateOrigins</code> for sites on your own network, <code>identity</code> for another operating-system user. Or a function that connects to one that runs elsewhere</td></tr>
          <tr><td style={{ whiteSpace: "nowrap" }}><code>keyService</code></td><td>The key service in a process of its own, apart from your handlers</td></tr>
          <tr><td style={{ whiteSpace: "nowrap" }}><code>tools</code></td><td>Tools that definitions pick while they run</td></tr>
        </tbody>
      </table>
      <p>
        <code>shownAs</code>, beside it, gives the name people read when they are asked. It is
        the agent&apos;s name when left out. On an agent, <code>vault</code> is{" "}
        <code>true</code> or takes:
      </p>
      <table>
        <thead><tr><th>Option</th><th>What it is for</th></tr></thead>
        <tbody>
          <tr><td style={{ whiteSpace: "nowrap" }}><code>tools</code></td><td>Its own tools that take secrets</td></tr>
          <tr><td style={{ whiteSpace: "nowrap" }}><code>waitMs</code></td><td>How long a call waits for the person before the agent goes on. At most nine minutes</td></tr>
          <tr><td style={{ whiteSpace: "nowrap" }}><code>http</code></td><td><code>false</code> leaves out <code>glove_http_request</code></td></tr>
          <tr><td style={{ whiteSpace: "nowrap" }}><code>sign</code></td><td><code>true</code> adds <code>glove_vault_sign</code>, for keys that never leave the keyholder</td></tr>
        </tbody>
      </table>
      <p>
        <Link href="/foundry/docs/capabilities#builtins"><code>builtins</code></Link> keeps single
        tools from an agent. The group is <code>vault</code>.
      </p>

      <h2 id="typed">Secrets typed on a terminal, and calls</h2>
      <p>
        What somebody types into a <code>secret</code> input of a{" "}
        <Link href="/foundry/docs/terminals#secrets">terminal</Link> can go straight into the
        vault. During a <Link href="/foundry/docs/voice">live call</Link>, what became of a call
        is told at the next pause, and <code>announceVault</code> changes how. When the caller
        hung up, it is saved to the conversation for the next call.
      </p>

      <h2 id="api">Over HTTP</h2>
      <p>
        <code>POST /api/vaults/:owner/:method</code> takes the arguments of a method by name and
        answers <code>{"{ result }"}</code> or <code>{"{ error: { code, message } }"}</code>.{" "}
        <code>GET /api/vaults/:owner/events</code> streams what <code>watch</code> gives. The
        client does both. The owner&apos;s id is part of the address, so this is for your own
        server, which knows who is signed in. Without <code>requestAuthorization</code> every
        request is refused, because any program on the machine, an agent&apos;s own shell
        included, could say yes in the person&apos;s name.
      </p>

      <h2 id="log">What to look at</h2>
      <ul>
        <li>
          <code>vault.log()</code> is the person&apos;s own log: what was asked, allowed, used,
          saved and removed, by whom and where. Nothing changes or deletes an entry.
        </li>
        <li>
          In Foundry&apos;s event log, <code>vault.undeliverable</code> says that the
          conversation that should hear of something is gone, and <code>vault.failed</code> that
          a vault couldn&apos;t be read. No event holds a value, or what a call with one
          returned to the runtime.
        </li>
        <li>
          Back up <code>vault.store</code> and the executor&apos;s folder. If the folder and
          somebody&apos;s recovery code are both lost, nobody can get their secrets back.
        </li>
      </ul>
      <p>
        Read <Link href="/docs/vault#limits">what it doesn&apos;t protect against</Link> before
        you rely on it. The most important one here: an agent with a shell on the machine and user
        account of the executor can read its folder.
      </p>

      <h2 id="browser">Agents with a browser</h2>
      <p>
        An agent signs in to a website with{" "}
        <Link href="/docs/vault#browser">a tool that types the password into the page</Link>. Put
        it in <code>vault.tools</code> of the application, and give the agent&apos;s browser{" "}
        <code>hideWhile: &quot;[data-vault]&quot;</code>, so that it gets no picture and no text of
        the page while the password is on it.
      </p>

      <h2 id="related">Related</h2>
      <ul>
        <li><Link href="/docs/vault">The vault</Link> on its own, and its <a href={README} target="_blank" rel="noopener noreferrer">README</a></li>
        <li><Link href="/foundry/docs/approvals">Approvals &amp; steering</Link>, for calls that need a yes and hold no secret</li>
        <li><Link href="/foundry/docs/applications">Apps &amp; transmissions</Link>, for accounts your application signs in to itself</li>
        <li><Link href="/foundry/docs/deploy">Deploy &amp; security</Link></li>
      </ul>
    </article>
  );
}
