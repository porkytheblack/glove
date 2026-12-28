import { CodeBlock } from "@/components/code-block";
import { docsMetadata } from "@/lib/docs-nav";

export const metadata = docsMetadata("/docs/vault", {
  description:
    "Let an agent use a password, an API key or a signing key without seeing it: references in tool calls, a separate process that puts the value in, and a person who says yes.",
});

const SOURCE = "https://github.com/porkytheblack/glove/blob/main/packages/glove-vault";

export default function VaultPage() {
  return (
    <div className="docs-content">
      <h1>Vault</h1>

      <p>
        An agent with a vault can use a password, an API key or a signing key
        without seeing it. It writes a reference such as{" "}
        <code>{'{ "$vault": "vlt_8Q2F" }'}</code> in a tool call. A separate
        process puts in the real value at the last step, after the person
        allowed it, and only for the site or tool the item was saved for. In the
        result, the agent reads <code>‹Shop key value›</code> where the value
        was.
      </p>

      <h2 id="parts">Who can read what</h2>
      <table>
        <thead>
          <tr><th>Part</th><th>Where it runs</th><th>What it can read</th></tr>
        </thead>
        <tbody>
          <tr><td>Agent and vault</td><td>Your application&apos;s process</td><td>Titles, sites, the log, and items it can&apos;t open</td></tr>
          <tr><td>Executor</td><td>A child process, from <code>startExecutor</code></td><td>One value at a time, while it is used</td></tr>
          <tr><td>Keyholder</td><td>The owner&apos;s device, or a key service next to the executor</td><td>The owner&apos;s items</td></tr>
        </tbody>
      </table>

      <h2 id="which">Which package for which secret</h2>
      <table>
        <thead>
          <tr><th>The secret</th><th>Use</th></tr>
        </thead>
        <tbody>
          <tr><td>Belongs to a person, who should say yes</td><td><code>glove-vault</code></td></tr>
          <tr><td>Your application&apos;s own API key, for scripts in a working environment</td><td><code>credentials</code> in <code>glove-env-fetch</code></td></tr>
          <tr><td>Settings that scripts look up by name, in a store you already have</td><td><code>glove-env-secret</code></td></tr>
        </tbody>
      </table>
      <p>
        The other two are simpler. They ask nobody, and your application&apos;s
        process holds the values.
      </p>

      <h2 id="mount">One person, one computer</h2>
      <p>
        This path keeps the keys on the same computer as the agent. It is quick
        to set up, and your agent can go on while you are away. It also means
        that whoever can read your files can open the vault.
      </p>
      <CodeBlock language="bash" code={`pnpm add glove-vault glove-core`} />
      <CodeBlock
        filename="vault.ts"
        code={`import { createVault } from "glove-vault";
import { startExecutor } from "glove-vault/executor";
import { FileVaultStore } from "glove-vault/file";

export const owner = "me";
// A process of its own, the only one that holds a real value.
export const executor = await startExecutor({ folder: "./private/executor", keyService: true });
export const vault = createVault({ owner, store: new FileVaultStore("./private/vault"), executor });`}
      />
      <CodeBlock
        filename="agent.ts"
        code={`import { describeDestination, mountVault } from "glove-vault";
import { owner, vault } from "./vault.js";

mountVault(agent, {
  access: vault,
  agent: { id: "helper", name: "Helper" },
  ownerStarted: true, // Everything this agent is told here comes from its owner.
});

vault.watch(async (event) => {
  if (event.type !== "release.ask") return;
  const { id, agent_name, title, destination, purpose } = event.release;
  const yes = await ask(\`\${agent_name} wants to use "\${title}" on \${describeDestination(destination)}. Its reason: \${purpose ?? "none"}\`); // yours
  await vault.decide(id, yes ? { allow: "once" } : { decline: true }, { id: owner, via: "terminal" });
});`}
      />
      <p>
        Before that, a vault needs two ways in, here the key service and a
        recovery code on paper. The{" "}
        <a href={`${SOURCE}/README.md#one-person-one-computer`} target="_blank" rel="noopener noreferrer">README</a>{" "}
        has the short programs that set one up, save a secret, and let you back
        in when the folder is lost.
      </p>
      <p>
        <strong>
          The question comes from your program, and the answer goes to the
          vault.
        </strong>{" "}
        A &ldquo;yes&rdquo; in a chat never releases a secret, because the agent
        or a web page could have written it.
      </p>

      <h3 id="tools">The tools the agent gets</h3>
      <table>
        <thead>
          <tr><th>Tool</th><th>What it does</th></tr>
        </thead>
        <tbody>
          <tr><td><code>glove_vault_list</code></td><td>Lists titles, sites and fields. Never a value, and nothing worked out from one</td></tr>
          <tr><td><code>glove_vault_save</code></td><td>Asks the person to save a secret it needs. It never takes the secret itself</td></tr>
          <tr><td><code>glove_http_request</code></td><td>Sends a request, with references in the headers or the body. <code>http: false</code> leaves it out</td></tr>
          <tr><td><code>glove_vault_sign</code></td><td>Signs with a key that never leaves the keyholder, with <code>sign: true</code></td></tr>
        </tbody>
      </table>
      <CodeBlock
        language="json"
        filename="what the agent writes"
        code={`{
  "url": "https://api.shop.example/orders",
  "headers": { "authorization": { "$vaultText": ["Bearer ", { "$vault": "vlt_8Q2F" }] } }
}`}
      />

      <h2 id="yes">What a yes covers</h2>
      <table>
        <thead>
          <tr><th>The person allows</th><th>Then it covers</th></tr>
        </thead>
        <tbody>
          <tr><td><code>once</code></td><td>This one call</td></tr>
          <tr><td><code>task</code></td><td>The same agent, item, field and site, until <code>vault.endTask(task)</code></td></tr>
          <tr><td><code>always</code></td><td>The same, until <code>vault.deleteGrant(id)</code></td></tr>
        </tbody>
      </table>
      <ul>
        <li>
          <strong>A standing yes counts only for work the owner started.</strong>{" "}
          In a turn that an event or somebody else&apos;s message started or
          joined, the person is asked again, so a stranger&apos;s email
          can&apos;t spend it.
        </li>
        <li>
          While a question is open the agent hears that the person was asked,
          and goes on with other work. It is told later how the call ended, even
          when its process was started again in between.
        </li>
        <li>A question stays open for three minutes.</li>
        <li>
          The value goes nowhere but to the site or tool the item is saved for.
          A redirect to another host drops it, and a reference in an argument
          that doesn&apos;t take one is refused, for every tool the agent has.
        </li>
      </ul>

      <h2 id="devices">Keys on the owner&apos;s devices</h2>
      <p>
        For an application with more than one person in it. Nobody but the
        owner&apos;s devices can open an item: your server keeps what they
        sealed, and the executor gets only the values that one call needs. Leave{" "}
        <code>keyService</code> out, and let the devices reach their vault
        behind your own sign-in:
      </p>
      <CodeBlock
        filename="app/api/vault/[[...path]]/route.ts"
        code={`import { createVaultHandler } from "glove-vault/http";

const handle = createVaultHandler({
  async access(request) {
    const user = await currentUser(request); // yours
    return user ? { vault: vaultOf(user.id), by: { id: user.id } } : undefined;
  },
});
export { handle as GET, handle as POST };`}
      />
      <p>
        In the browser or the app, <code>createVaultClient</code> has the same
        methods again, and <code>glove-vault/keyholder</code> opens items and
        answers. Both need only WebCrypto. A passkey can be a way in as well.
        The{" "}
        <a href={`${SOURCE}/README.md#keys-on-the-owners-devices`} target="_blank" rel="noopener noreferrer">README</a>{" "}
        has the programs for a first visit, for answering, and for adding,
        removing and recovering a device.
      </p>

      <h2 id="own-tools">Tools of your own</h2>
      <p>
        Declare the tool once and give it to both sides. The agent sees the
        declaration. The executor runs the handler, with the real value in the
        arguments.
      </p>
      <CodeBlock
        filename="tools.ts"
        code={`import { vaultTool } from "glove-vault";
import { z } from "zod";

export const sendText = vaultTool({
  name: "send_text",
  description: "Send a text message to a phone.",
  inputSchema: z.object({ token: z.string(), to: z.string(), text: z.string() }),
  accepts: { token: { kinds: ["secret"], destination: "tool" } },
  handler: new URL("./send-text.js", import.meta.url),
});

startExecutor({ folder: "./private/executor", tools: [sendText] });
mountVault(agent, { access: vault, agent: { id: "helper" }, tools: [sendText] });`}
      />
      <p>
        Node loads the handler itself, with no bundler and no <code>tsx</code>.
        For a tool of somebody else&apos;s, such as one from an MCP server,{" "}
        <code>markTool</code> adds the marks by name, and calls with a reference
        go to your handler.
      </p>

      <h2 id="browser">An agent with a browser</h2>
      <p>
        A sign-in page needs the real password typed into it. Give the agent a
        tool for that. Its handler runs in the executor, connects to the browser
        the agent uses, checks that it is at the right site, and types there.
      </p>
      <CodeBlock
        filename="sign-in.ts"
        code={`export const signIn = vaultTool({
  name: "sign_in",
  description: "Type a saved password into the page that is open in your browser, and send the form. Fill in the username first.",
  inputSchema: z.object({ page: z.string().describe("The address of the page"), password: z.string() }),
  accepts: { password: { kinds: ["login"], destination: "page" } }, // only on the site it was saved for
  handler: new URL("./type-password.js", import.meta.url),
});`}
      />
      <p>
        The{" "}
        <a href={`${SOURCE}/README.md#an-agent-with-a-browser`} target="_blank" rel="noopener noreferrer">README</a>{" "}
        has the handler, for any Chrome with a debugging address. It marks the
        field with <code>data-vault</code> before it types, and takes the mark
        away once the password is nowhere on the page.
      </p>
      <p>
        That mark tells the process that runs the browser when there is
        something to hide. A screenshot can show a password, and the page&apos;s
        text holds what is in its fields. Glove&apos;s browsers give the agent
        nothing from the page meanwhile:
      </p>
      <CodeBlock
        code={`mountBrowser(agent, { adapter: cdpBrowser({ sessions, hideWhile: "[data-vault]" }) });`}
      />
      <p>
        In a live view, a recording or a browser you run yourself, cover the
        field in the picture. With Playwright:
      </p>
      <CodeBlock
        code={`await page.screenshot({ mask: [page.locator("[data-vault], input[type=password]")] });`}
      />
      <p>
        A cover hides the field, not every place where a page can repeat what was
        typed. These help with the rest:
      </p>
      <ul>
        <li>
          Turn off video, network and console logs while a password is used. The
          sign-in request holds it.
        </li>
        <li>
          Don&apos;t let the agent run scripts of its own in pages it signs in to.
          A script can read a field and change the value so that no search finds
          it.
        </li>
        <li>
          After the sign-in, the browser&apos;s cookies open the account as well
          as the password does. Keep a saved browser profile as carefully as the
          vault, or delete it when the task ends.
        </li>
        <li>
          For an account that matters most, hand the browser to the person for
          the sign-in, or use an API key and a web request.
        </li>
      </ul>

      <h2 id="limits">What this doesn&apos;t protect against</h2>
      <ul>
        <li>
          <strong>A shell on the same user account.</strong> An agent that can
          run commands as the user who runs the executor can read its folder,
          and with the key service that opens the vault. Give the executor
          another user with <code>identity</code>, or don&apos;t give that agent
          a shell.
        </li>
        <li>
          <strong>The site or tool that gets the value,</strong> and what the
          agent does there. The vault checks where a value goes, not what it
          does.
        </li>
        <li>
          <strong>A value in disguise.</strong> Exact copies and common
          encodings are taken out of results. A site that shows a part of the
          value, or some other form of it, shows that to the agent.
        </li>
        <li>
          <strong>Your server, when somebody else controls it.</strong> With a
          key service they can approve releases themselves. With keys on the
          devices they have to ask.
        </li>
      </ul>
      <p>
        The README&apos;s{" "}
        <a href={`${SOURCE}/README.md#what-this-doesnt-protect-against`} target="_blank" rel="noopener noreferrer">
          full list
        </a>{" "}
        is worth reading before you rely on it.
      </p>

      <h2 id="related">Related</h2>
      <ul>
        <li>
          <a href={`${SOURCE}/docs/vaults.md`} target="_blank" rel="noopener noreferrer">The protocol</a>, with a table of
          every rule and where the code keeps it
        </li>
        <li>
          <a href="/foundry/docs/vault">Vaults in Foundry</a>: one for everybody
          the agents work for, and answers while no agent runs
        </li>
        <li>
          <a href="/docs/terminals">Terminals</a>, whose secret inputs can go
          straight into a vault
        </li>
        <li>
          <a href="/docs/core">Tool call guards</a> in <code>glove-core</code>,
          which keep references out of the wrong tools
        </li>
      </ul>
    </div>
  );
}
