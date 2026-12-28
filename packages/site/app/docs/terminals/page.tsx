import { CodeBlock } from "@/components/code-block";
import { docsMetadata } from "@/lib/docs-nav";

export const metadata = docsMetadata("/docs/terminals", {
  description:
    "Screens an agent describes as plain data and people answer with a tap: in your app, in a chat app or in a browser. One answer counts once, even days later.",
});

const SOURCE = "https://github.com/porkytheblack/glove/blob/main/packages/glove-terminals";

export default function TerminalsPage() {
  return (
    <div className="docs-content">
      <h1>Terminals</h1>

      <p>
        A terminal is a small screen an agent makes for the person it works
        with: options to choose from, a form, things to compare, a list, a map.
        The agent describes it as plain data, and the person gets something to
        tap. It has a link that works in your app, in a chat app and in a
        browser. The answer reaches the agent once, even if it comes two days
        later and your server was restarted in between.
      </p>
      <p>
        They have nothing to do with a command line. Together with{" "}
        <a href="/docs/caches">caches</a> they are the successors to the
        display manager: see <a href="#display-stack">what becomes what</a>.
      </p>

      <h2 id="mount">Give an agent terminals</h2>

      <CodeBlock language="bash" code={`pnpm add glove-terminals`} />
      <CodeBlock
        filename="agent.ts"
        code={`import { createServer } from "node:http";
import { mountTerminals } from "glove-terminals";
import { FileTerminalStore } from "glove-terminals/file";
import { createTerminalHandler } from "glove-terminals/http";
import { nodeListener } from "glove-terminals/node";

// glove is a built agent.
const terminals = await mountTerminals(glove, {
  store: new FileTerminalStore({ directory: "./data/terminals" }),
  agent: "ada",
  shownAs: { name: "Ada", works_for: "Jo" },
  link: ({ token }) => \`https://go.example.com/t/\${token}\`,
  prime: true, // Tells the model how to write one, in its system prompt. The default.
});

const handle = createTerminalHandler({
  terminals,
  access: async ({ request }) => {
    const person = await signedIn(request); // yours
    return { access: "full", ...(person ? { by: { ...person, outside: person.id !== "jo" } } : {}) };
  },
});
createServer(nodeListener(handle, { origin: "https://go.example.com" })).listen(8080);

await glove.processRequest("Which bus gets me to Nakuru before noon?");`}
      />

      <p>
        With <code>prime</code>, <code>mountTerminals</code> puts a guide to
        writing terminals in front of the agent&apos;s system prompt, and{" "}
        <code>unmount()</code> takes it out again. It is on unless you pass{" "}
        <code>false</code>. To write the prompt yourself, turn it off and put{" "}
        <code>terminalGuide()</code> where you want it.
      </p>
      <p>The model then writes a terminal in its reply, where it should stand:</p>
      <CodeBlock
        language="yaml"
        filename="what the agent writes"
        code={`Two buses get you there before noon.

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
</terminal>`}
      />
      <p>
        Nobody sees that description. People read the first line, and the
        terminal opens at its link. When Jo presses a button, the agent gets a
        turn of its own that begins like this:
      </p>
      <CodeBlock
        language="text"
        filename="what the agent hears"
        code={`The terminal "Which bus?" (trm_Zk3QeW9rT1uB) was answered by Jo, with a tap.
- 6:30 departure (early): Pick this one (pick). Value: KQ-0630.`}
      />
      <p>
        When a description can&apos;t work, the agent is told where and why in
        the same turn and writes it again. JSON, TOML and XML work as well as
        YAML.
      </p>

      <h3 id="tools">The tools it gets</h3>
      <table>
        <thead>
          <tr><th>Tool</th><th>What the agent does with it</th></tr>
        </thead>
        <tbody>
          <tr><td><code>glove_terminal_open</code></td><td>Opens a terminal with a call, for when nothing it writes is shown as text, or when it needs the link</td></tr>
          <tr><td><code>glove_terminal_update</code></td><td>Changes one that is open, by the parts that differ</td></tr>
          <tr><td><code>glove_terminal_check</code></td><td>Reads one as it stands, lists them, or closes one</td></tr>
          <tr><td><code>glove_terminal_answer</code></td><td>Answers for somebody who said it in words</td></tr>
          <tr><td><code>glove_terminal_</code> and a template&apos;s name</td><td>Opens that template</td></tr>
          <tr><td><code>glove_terminal_save</code></td><td>Keeps a design as a template, with <code>savedTemplates</code></td></tr>
          <tr><td><code>glove_terminal_icons</code></td><td>Looks for an icon, with <code>icons</code></td></tr>
        </tbody>
      </table>

      <h2 id="life">What happens to a terminal</h2>
      <ul>
        <li>
          It stays open until it is answered, closed, or out of time. Nothing
          waits for it: the agent&apos;s turn ends as usual, and the answer
          starts a new one.
        </li>
        <li>
          <strong>One answer counts, once.</strong> Two people who press at the
          same moment get one answer between them, and the second sees what the
          first chose. A press that is sent twice is one press.
        </li>
        <li>
          With <code>mode: multi</code> each tab wants an answer of its own, and
          the agent is told when the last one is in.
        </li>
        <li>
          The agent can change it while it is open, and people see the change
          at once. A tab that has its answer stays as it is.
        </li>
        <li>
          One that runs out of time, or is closed, doesn&apos;t wake the agent.
        </li>
      </ul>

      <h2 id="app">In your app</h2>
      <p>
        <code>text_delta</code> never holds a part of a description, so a
        voice pipeline doesn&apos;t read one aloud and a chat doesn&apos;t show
        one. Subscribers get four events instead:
      </p>
      <table>
        <thead>
          <tr><th>Event</th><th>Holds</th><th>What to do</th></tr>
        </thead>
        <tbody>
          <tr><td style={{ whiteSpace: "nowrap" }}><code>terminal_draft</code></td><td><code>draft</code>, <code>document</code></td><td>Draw the document as a card with nothing in it that works. It comes again as more is written</td></tr>
          <tr><td style={{ whiteSpace: "nowrap" }}><code>terminal_dropped</code></td><td><code>draft</code>, <code>reason</code>, <code>message?</code></td><td>Take that draft away</td></tr>
          <tr><td style={{ whiteSpace: "nowrap" }}><code>terminal_opened</code></td><td><code>id</code>, <code>url</code>, <code>draft?</code></td><td>Put the terminal in the draft&apos;s place, or where the reply is now</td></tr>
          <tr><td style={{ whiteSpace: "nowrap" }}><code>terminal_changed</code></td><td><code>id</code>, <code>revision</code>, <code>status</code></td><td>Read it again</td></tr>
        </tbody>
      </table>

      <h3 id="react">With glove-react</h3>
      <p>
        <code>useGlove</code> follows those events. Its timeline has an entry of
        the kind <code>terminal</code> where the agent wrote one, or after the
        call that opened it, and the entry is there again after a reload.{" "}
        <code>{"<Render>"}</code> shows its link until you say how to draw it.
      </p>

      <h3 id="components">With your own components</h3>
      <p>
        A terminal&apos;s link gives its data to whoever asks for it, much as a
        page gives chat apps a preview. So your app can draw terminals with the
        components it already has. Say once what each part looks like:
      </p>
      <CodeBlock
        filename="terminal.tsx"
        code={`import { createTerminalView } from "glove-react/terminals";

export const Terminal = createTerminalView({
  Card: ({ terminal, children }) => (
    <section className="card"><h3>{terminal.title}</h3>{children}</section>
  ),
  Button: ({ button }) => (
    <button className={\`btn btn-\${button.style ?? "plain"}\`} onClick={button.press} disabled={button.disabled}>
      {button.label}
    </button>
  ),
  Input: ({ input }) => (
    <input className="field" type={input.type} value={input.value} onChange={(event) => input.set(event.target.value)} />
  ),
});`}
      />
      <p>
        <code>Terminal</code> draws any terminal with those. It reads the data
        from the link, keeps it in step with the host, holds what people put in,
        sends their answer, shows what is wrong with it, and asks before a
        button that takes two taps. In a chat it goes here:
      </p>
      <CodeBlock
        filename="chat.tsx"
        code={`<Render
  glove={glove}
  renderTerminal={({ entry }) => <Terminal url={entry.url} draft={entry.draft} />}
/>`}
      />
      <p>
        <code>draft</code> shows the terminal while the agent still writes it. In
        any other place, a <code>url</code> is enough. A part you leave out is a
        plain element with a <code>data-terminal</code> attribute to style it by.
        Each part is given what it draws, and also <code>terminal</code> and{" "}
        <code>tab</code>:
      </p>
      <table>
        <thead>
          <tr><th>Part</th><th>Gets</th><th>Draws</th></tr>
        </thead>
        <tbody>
          <tr><td><code>Card</code></td><td><code>children</code></td><td>Around everything. <code>terminal</code> has the title, the prompt and who asks</td></tr>
          <tr><td><code>Tabs</code>, <code>Tab</code></td><td><code>tab</code></td><td>The row of tabs, when one is open at a time</td></tr>
          <tr><td><code>Panel</code></td><td><code>tab</code>, <code>children</code></td><td>Around the content of one tab</td></tr>
          <tr><td><code>Heading</code>, <code>Headline</code>, <code>Summary</code>, <code>Facts</code>, <code>Content</code>, <code>Images</code>, <code>Files</code>, <code>Source</code></td><td>What it draws, such as <code>facts</code></td><td>What the agent says. <code>Content</code> gets Markdown</td></tr>
          <tr><td><code>List</code>, <code>Item</code></td><td><code>section</code>, <code>item</code>, <code>children</code></td><td>Things to go through. An item that can be tapped has <code>item.press</code></td></tr>
          <tr><td><code>Field</code></td><td><code>input</code>, <code>children</code></td><td>Around an input: its label</td></tr>
          <tr><td><code>Input</code></td><td><code>input</code></td><td>Text, numbers, email addresses, phone numbers, days and secrets</td></tr>
          <tr><td><code>Choice</code>, <code>Upload</code>, <code>Location</code></td><td><code>input</code></td><td>The other kinds of input</td></tr>
          <tr><td><code>Hint</code>, <code>Problem</code></td><td><code>hint</code>, <code>problem</code></td><td>What a button will do, and what is wrong with an input</td></tr>
          <tr><td><code>Buttons</code>, <code>Button</code></td><td><code>button</code></td><td>The row, and each button in it</td></tr>
          <tr><td><code>Confirm</code></td><td><code>asking</code></td><td>The question before a second tap. It uses your <code>Button</code></td></tr>
          <tr><td><code>Answer</code></td><td><code>answer</code></td><td>What was answered, by whom, and how the button&apos;s action went</td></tr>
          <tr><td><code>Notice</code>, <code>Loading</code>, <code>Icon</code></td><td><code>notice</code>, <code>name</code></td><td>Messages, the time before there is anything to see, and your icons</td></tr>
        </tbody>
      </table>
      <p>
        <code>{"useTerminal({ url, draft })"}</code> gives the same data and
        functions without any parts, for drawing all of it yourself. Outside
        React, <code>createTerminalClient</code> from{" "}
        <code>glove-terminals/client</code> does the same work, and{" "}
        <code>readTerminal(url)</code> reads a terminal once. It gives{" "}
        <code>undefined</code> for a link that is no terminal, so you can try any
        link you are about to preview. If your app is on another site than the
        links, list it in <code>origins</code> of the web handler.
      </p>

      <h3 id="history">In saved conversations</h3>
      <p>
        The agent&apos;s history keeps each reply as it was written, and{" "}
        <code>reply_parts</code> says where the terminals stood.{" "}
        <code>replyText</code> gives what people read, with whatever you put in
        their place, and <code>replyPieces</code> gives the text and the parts
        in order, for drawing them yourself.
      </p>
      <CodeBlock
        code={`import { replyText } from "glove-core";

for (const message of await glove.store.getMessages()) {
  if (message.sender === "agent") console.log(replyText(message, (part) => part.url));
}`}
      />

      <h2 id="links">Links, and who gets what</h2>
      <p>
        <code>createTerminalHandler</code> takes a web <code>Request</code> and
        gives a <code>Response</code>: the page, the terminal as data, what
        people do, its changes as they happen, and files. All of it is at the
        terminal&apos;s own address or below, so in Next.js it is{" "}
        <code>app/t/[...path]/route.ts</code> with{" "}
        <code>{"export { handle as GET, handle as POST }"}</code>.{" "}
        <code>access</code> is asked for every request:
      </p>
      <table>
        <thead>
          <tr><th>It returns</th><th>They</th></tr>
        </thead>
        <tbody>
          <tr><td><code>{'{ access: "full", by }'}</code></td><td>See it and can answer</td></tr>
          <tr><td><code>{'{ access: "reduced" }'}</code></td><td>See it without its buttons</td></tr>
          <tr><td><code>{'{ access: "sign_in", signInUrl }'}</code></td><td>Get its title and the way to sign in</td></tr>
          <tr><td><code>{'{ access: "none" }'}</code></td><td>Get what they would for a link that leads nowhere</td></tr>
        </tbody>
      </table>
      <p>
        Chat apps read a link without signing in, so the preview they show
        holds what <code>access</code> gives a stranger. A link can&apos;t be
        guessed, opening one changes nothing, and{" "}
        <code>terminals.withdraw(id)</code> takes one back for good.
      </p>

      <h2 id="answers">Who answered, and what that permits</h2>
      <p>
        <strong>
          Only <code>outside: false</code> in <code>by</code> makes somebody the
          person the agent works for.
        </strong>{" "}
        Leave it out, or leave out <code>by</code>, and their answer counts as
        an outsider&apos;s.
      </p>
      <ul>
        <li>
          An answer from the person the agent works for is their word, as if
          they had typed it.
        </li>
        <li>
          An answer from anybody else is information. The agent is told that it
          permits nothing, and in the turn it started, a permission the owner
          gave for good doesn&apos;t count: they are asked again.
        </li>
        <li>
          People also answer in words, and the agent then calls{" "}
          <code>glove_terminal_answer</code>. Who said it comes from the
          call&apos;s <code>actor</code> or from <code>speaker</code>, never
          from the model. A button that asks twice, a file and a secret always
          need the person&apos;s own tap.
        </li>
      </ul>

      <h2 id="buttons">Buttons that do something</h2>
      <p>
        A button can carry one call of a tool the agent has. The call is made
        when the answer is in, with every check it would get if the agent made
        it, and the owner&apos;s own tap is their permission for that one call:
      </p>
      <CodeBlock
        language="yaml"
        code={`- id: book
  label: Book it
  confirm: Book for KES 1,450?
  action:
    tool: book_bus
    input: {bus: early, seats: "{{$inputs.seats}}"}`}
      />
      <p>
        It is made once, never again, and the agent is told how it ended. If
        your process stops in the middle, the agent is told that nobody knows
        whether it went through. People see what the call will do in a sentence
        the agent can&apos;t write, which <code>describeAction</code> gives. A
        tap can also tell the agent something without answering (
        <code>emit</code>), or change a record in a{" "}
        <a href="/docs/caches">cache</a> (<code>write</code>) with no agent
        running at all.
      </p>

      <h2 id="records">Lists of records</h2>
      <p>
        With <a href="/docs/caches">glove-caches</a>, a terminal shows records
        from a saved query, and open terminals follow every change:
      </p>
      <CodeBlock
        language="yaml"
        code={`title: Unpaid invoices
rows:
  unpaid: {cache: shop, query: unpaid}
tabs:
  - id: list
    label: This week
    list:
      from: unpaid
      title: "{{$item.customer}}"
      detail: "{{$item.total}}, due {{$item.due}}"
      buttons:
        - id: paid
          label: Mark as paid
          quiet: true
          on_tap:
            - op: write
              cache: shop
              write: [{op: update, table: invoices, id: "{{$item.id}}", set: {status: paid}, if: {status: unpaid}}]`}
      />
      <CodeBlock
        code={`import { mountCaches } from "glove-caches";
import { FileCacheStore } from "glove-caches/file";

const caches = mountCaches(glove, {
  store: new FileCacheStore({ directory: "./data/caches" }),
  agent: "ada",
  // A new design may not break a terminal that is open.
  checkDesign: (design) => terminals.checkDesign(design),
});
const terminals = await mountTerminals(glove, { store, agent: "ada", link, caches });`}
      />

      <h2 id="templates">Templates</h2>
      <p>
        A template is a terminal designed in advance. The agent gives it data,
        and each one has a tool of its own with that data as its parameters.
        Four come with the package: <code>productComparison</code>,{" "}
        <code>priceComparison</code>, <code>placesMap</code> and{" "}
        <code>routeMap</code>.
      </p>
      <CodeBlock
        code={`import type { TerminalTemplate } from "glove-terminals";
import { FileTemplateStore } from "glove-terminals/file";
import { placesMap, priceComparison } from "glove-terminals/templates";

const reminder: TerminalTemplate = {
  template: "reminder",
  about: "Ask whether something is done",
  data: { type: "object", required: ["task"], properties: { task: { type: "string" } } },
  document: ({ task }) => ({
    title: String(task),
    tabs: [{ label: "Done?", buttons: [{ id: "done", label: "Done" }, { id: "later", label: "Later", quiet: true }] }],
  }),
};

await mountTerminals(glove, {
  store,
  link,
  templates: [reminder, priceComparison, placesMap],
  // Lets the agent keep designs of its own.
  savedTemplates: new FileTemplateStore("./data/templates.json"),
});`}
      />

      <h2 id="options">What a terminal can hold</h2>
      <p>
        That depends on what you give it. A document that asks for something
        you didn&apos;t set up is refused, or the part is left out, and the
        agent hears why.
      </p>
      <table>
        <thead>
          <tr><th>Option</th><th>For</th></tr>
        </thead>
        <tbody>
          <tr><td><code>keepSecret</code></td><td>Keeps what somebody typed into a <code>secret</code> input and returns a reference, such as one into a <a href="/docs/vault">vault</a>. The agent, the store and the log only ever have the reference</td></tr>
          <tr><td><code>files</code></td><td>Where files go that people give. <code>FileTerminalFiles</code> keeps them in a folder</td></tr>
          <tr><td><code>pictures</code></td><td>Sites that pictures may come from. No picture is shown without it, because an address can carry words out to whoever runs the site</td></tr>
          <tr><td><code>icons</code></td><td>The names of the icons you draw. One emoji always works</td></tr>
          <tr><td><code>backgrounds</code></td><td>Backgrounds of your own for a full screen</td></tr>
          <tr><td><code>reaches</code>, <code>withhold</code></td><td>Which terminals, and which tools, an agent has that talks with several people</td></tr>
        </tbody>
      </table>

      <h2 id="voice">On a call</h2>
      <p>
        With the <a href="/docs/voice">voice pipeline</a> an agent can write a
        terminal in its reply: the description is taken out before anything is
        spoken. A speech-to-speech model says what it writes, so mount with{" "}
        <code>inReplies: false</code> there. The agent then opens terminals with
        the tool, and your app shows the one from <code>terminal_opened</code>.
      </p>

      <h2 id="storage">Where they are kept</h2>
      <p>
        There is no default, so nobody finds out late that the answers were
        only in memory. <code>FileTerminalStore</code> keeps each terminal in a
        file, and several processes on one machine can use it at once. For a
        database you write four functions, and only <code>replace</code> needs
        care: it swaps in a new version only while the stored one is still at
        the revision it was made from. The{" "}
        <a href={`${SOURCE}/README.md#where-terminals-are-kept`} target="_blank" rel="noopener noreferrer">README</a>{" "}
        has one for Postgres.
      </p>

      <h2 id="display-stack">Coming from the display stack</h2>
      <p>
        With the <a href="/docs/display-stack">display stack</a>, a tool pushes
        a component you wrote, and the display manager holds it while the turn
        runs. Terminals and caches do that work with nothing held in memory:
      </p>
      <table>
        <thead>
          <tr><th>With the display manager</th><th>With terminals and caches</th></tr>
        </thead>
        <tbody>
          <tr>
            <td>Every tool with a screen has its own <code>render</code></td>
            <td>The agent describes the screen, and <a href="#app"><code>createTerminalView</code></a> draws all of them with one set of your components</td>
          </tr>
          <tr>
            <td><code>pushAndWait</code> holds the tool and the process until somebody answers</td>
            <td>The turn ends, and the answer starts one of its own</td>
          </tr>
          <tr>
            <td><code>pushAndForget</code> shows what a tool found</td>
            <td>A terminal without questions. One that <a href="#records">shows records</a> of a cache follows them as they change</td>
          </tr>
          <tr>
            <td>What is open is in the memory of one process</td>
            <td>Terminals are in their store, and records in a cache</td>
          </tr>
          <tr>
            <td>The person has your app open</td>
            <td>The person has the link</td>
          </tr>
        </tbody>
      </table>
      <p>
        Both work in the same agent, so you can move one tool at a time. Keep
        the display stack for a component only you can write, such as a payment
        form, whose answer the turn waits for. When a tool needs permission in
        the middle of a turn, Glove still asks through the display manager.
      </p>

      <h2 id="related">Related</h2>
      <ul>
        <li>
          <a href={`${SOURCE}/docs/terminals.md`} target="_blank" rel="noopener noreferrer">The protocol</a>: every field, the
          four formats, full screens with layers and state, how clients draw a
          terminal, and what a host has to check
        </li>
        <li>
          <a href={`${SOURCE}/README.md`} target="_blank" rel="noopener noreferrer">The README</a>: every option, many agents
          behind one address, two processes, and clients of your own
        </li>
        <li>
          <a href="/foundry/docs/terminals">Terminals and caches in Foundry</a>:
          kept by the application, answered while no agent runs
        </li>
        <li><a href="/docs/caches">Caches</a> and <a href="/docs/vault">Vault</a></li>
      </ul>
    </div>
  );
}
