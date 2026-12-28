import Link from "next/link";
import { BlogPostHeader } from "@/components/blog-post-header";
import { CodeBlock } from "@/components/code-block";
import { AnswerTimeline } from "@/components/terminal-diagrams";
import { getPost, postMetadata } from "@/lib/blog";

const post = getPost("terminals-and-caches")!;

export const metadata = postMetadata(post);

const SOURCE = "https://github.com/porkytheblack/glove/blob/main/packages";

export default async function Post() {
  return (
    <div className="docs-content">
      <BlogPostHeader post={post} />

      <p className="blog-lede">
        An agent that needs a decision asks for it in a sentence, and the person types one back. That works while
        both are in the chat. It stops working when there are six options to compare, or when the question is asked
        on Monday and answered on Wednesday. Glove now has <Link href="/docs/terminals">terminals</Link>, small
        screens an agent makes and people answer with a tap, and <Link href="/docs/caches">caches</Link>, tables it
        designs for records that last. Together they are the successors to the display manager.
      </p>

      <h2 id="asking">Asking is easy, being answered is not</h2>

      <p>
        Ask an agent for a bus to Nakuru before noon and it finds two. One leaves at 6:30, goes direct and costs KES
        1,450. The other leaves at 8:00, stops once and is cheaper. In a chat that is a paragraph to read, and
        &quot;the early one I think, unless there&apos;s no window seat&quot; is what the agent gets to work with.
      </p>

      <p>
        Glove&apos;s first answer to this was the display manager and
        its <Link href="/docs/display-stack">display stack</Link>: a tool shows a component and waits for what the
        person enters. Three things limit it:
      </p>

      <ul>
        <li>
          <strong>Somebody built the component before.</strong> An agent that compares buses today and caterers
          tomorrow needs one for each.
        </li>
        <li>
          <strong>The turn waits.</strong> Its process has to live until the person answers. In Foundry each run is
          a process of its own, and nobody keeps one open until Wednesday.
        </li>
        <li>
          <strong>What is on the stack is in memory.</strong> The open questions are gone when the process is, and
          the records behind a screen need a place of their own.
        </li>
      </ul>

      <p>
        What people build instead is a link: a page, a token, a table of open questions, a webhook that starts the
        agent again, and a rule for the person who presses twice. That is a small product for every question an
        agent might ask.
      </p>

      <p>
        Terminals take over the screen and the question. Caches take over what stands behind them.
      </p>

      <h2 id="written">The agent writes the screen</h2>

      <p>
        A terminal is a description in plain data. The agent puts it into its reply, where the screen should stand:
      </p>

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

      <p>Nobody sees that text. People read the sentence before it, and get this:</p>

      <figure>
        <img
          src="/blog/terminals-and-caches/which-bus.webp"
          width={1632}
          height={808}
          alt="The terminal on a phone, once in a light and once in a dark theme. It says that Ada, Jo's agent, asks: Which bus? There are two tabs, 6:30 departure for KES 1,450 and 8:00 departure for KES 1,200, and a button that says Pick this one."
        />
        <figcaption>
          The page that comes with <code>glove-terminals</code>, in a light and a dark theme. Your own app can draw
          the same terminal with its own components.
        </figcaption>
      </figure>

      <p>
        The link works in your app, in a chat app and in a browser. Nobody built a component for buses. The
        description holds no code either: it says what things are, a price, a list, a button, and
        whatever draws it decides how that looks.
      </p>

      <p>
        In your app, that is your components. You say once what a card, a button and an input look like, and every
        terminal any agent writes is drawn with them:
      </p>

      <CodeBlock
        filename="terminal.tsx"
        code={`const Terminal = createTerminalView({
  Card: ({ terminal, children }) => <Card title={terminal.title}>{children}</Card>,
  Button: ({ button }) => <Button onClick={button.press}>{button.label}</Button>,
  Input: ({ input }) => <TextField type={input.type} value={input.value} onChange={input.set} />,
});

<Terminal url={link} />`}
      />

      <p>
        The link gives the data, and <code>glove-react</code> does the rest: it keeps up with changes, holds what
        people put in, and sends the answer.
      </p>

      <p>
        When a description can&apos;t work, because it doesn&apos;t parse or a button calls a tool the agent
        doesn&apos;t have, the agent hears where and why in the same turn and writes it again.
      </p>

      <h2 id="wednesday">Wednesday</h2>

      <p>The agent&apos;s turn ends as usual after it has asked. Then nothing happens for two days.</p>

      <AnswerTimeline />

      <p>When Jo taps, the agent gets a turn that begins like this:</p>

      <CodeBlock
        language="text"
        filename="what the agent hears"
        code={`The terminal "Which bus?" (trm_Zk3QeW9rT1uB) was answered by Jo, with a tap.
- 6:30 departure (early): Pick this one (pick). Value: KQ-0630.`}
      />

      <p>A question that is open for days meets most of what can go wrong with one:</p>

      <ul>
        <li>
          <strong>Two people press at the same moment.</strong> One answer counts, and the second person sees what
          the first one chose.
        </li>
        <li>
          <strong>A phone with a bad signal sends the tap twice.</strong> It is one tap.
        </li>
        <li>
          <strong>The server stops between the tap and the turn.</strong> The answer is already stored, and the agent
          is told when it runs again.
        </li>
        <li>
          <strong>The early bus is full by Tuesday.</strong> The agent changes the terminal while it is open, and
          whoever has it on their screen sees it change.
        </li>
      </ul>

      <h2 id="permission">A tap can be the permission</h2>

      <p>
        A button can carry one call of a tool the agent has, such as <code>book_bus</code>. The call gets every check
        it would get if the agent made it, except the question whether that&apos;s all right. The owner has just
        answered it, by pressing a button that says what it does in a sentence the agent can&apos;t write.
      </p>

      <p>
        Such a call is made once and never again. If the process stops in the middle of it, the agent is told that
        nobody knows whether it went through, so it looks before it does anything else.
      </p>

      <p>
        All of this is for the owner. A link can be forwarded, so your application says who is looking at it. An
        answer from anybody else is information, such as &quot;Sam says Thursday is fine&quot;. It permits nothing,
        and in the turn it starts, what the owner once allowed for good doesn&apos;t count.
      </p>

      <h2 id="records">Records that last</h2>

      <p>
        Part of what an agent keeps isn&apos;t knowledge. The invoices of a shop are forty rows that change. As{" "}
        <Link href="/docs/memory">memories</Link> they would be forty sentences, and a model that adds up forty
        sentences will be wrong some day. In a file they look like whatever the model wrote last time.
      </p>

      <p>
        So the agent gets to design tables. It says which fields there are and which values a status can have, and
        from then on every record is checked against that:
      </p>

      <CodeBlock
        language="typescript"
        filename="shop.ts"
        code={`await caches.define({
  cache: "shop",
  version: 1,
  tables: {
    invoices: {
      fields: {
        id: "text",
        customer: "text",
        total: "number",
        due: "date",
        status: { type: "text", values: ["unpaid", "paid"], default: "unpaid" },
      },
    },
  },
  queries: {
    unpaid: {
      about: "Invoices still to be paid, soonest due first",
      sql: "select id, customer, concat('KES ', total) as total, due from invoices where status = 'unpaid' order by due",
    },
  },
});`}
      />

      <p>
        The agent does this with a tool, and your code can do the same. Four rules make the records something you
        can rely on:
      </p>

      <ul>
        <li>A write happens whole or not at all. The payment is added and the invoice is paid, or neither.</li>
        <li>
          <code>key</code> names what can arrive twice, such as a payment. The second time, nothing is written.
        </li>
        <li>
          <code>if</code> lets a change through only while the record still says what it did. An invoice that is
          already paid isn&apos;t paid again.
        </li>
        <li>
          A new design says what happens to the records that are there, or it is refused. None is lost without a
          line that says so.
        </li>
      </ul>

      <p>The records stay until somebody deletes them, so keep them where you keep things you can&apos;t lose.</p>

      <h2 id="together">Both together, and no agent running</h2>

      <p>A terminal can show the records of a saved query, and its buttons can change them:</p>

      <CodeBlock
        language="yaml"
        filename="what the agent writes"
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

      <figure>
        <img
          src="/blog/terminals-and-caches/unpaid-invoices.webp"
          width={1632}
          height={1256}
          alt="The terminal Unpaid invoices, before and after a tap. Before, it lists Ann Wanjiru, Baraka Hardware and Mlima Café, each with an amount, a date and a button that says Mark as paid. After the tap on the first one, Ann Wanjiru is gone from the list."
        />
        <figcaption>
          Before and after a tap on the first button. The record changed, and the list follows it. No model was asked.
        </figcaption>
      </figure>

      <p>
        Every open terminal that shows the invoice follows, on the phone in the shop and on the laptop at home. No
        model ran for it, because there was nothing to decide.
      </p>

      <p>
        In <Link href="/foundry/docs/terminals">Foundry</Link>, the other half is a playbook that writes records. A
        payment that comes in at night marks its invoice as paid, and no agent starts:
      </p>

      <CodeBlock
        language="typescript"
        filename="agents/shopkeeper/book-payment.ts"
        code={`export const bookPayment = composePlaybook({
  name: "book-payment",
  transmission: payments,
  match: { event: paymentReceived, routes: [paymentsInbound] },
  caches: [{
    cache: "shop",
    write: [
      { op: "update", table: "invoices", id: "{{$event.invoice}}", set: { status: "paid" }, if: { status: "unpaid" } },
    ],
  }],
});`}
      />

      <p>
        When the write is refused, because that invoice was paid last week, the agent runs after all and is told why.
        That is the case that needs somebody to think.
      </p>

      <h2 id="core">Two new parts of the core</h2>

      <p>Two parts of <code>glove-core</code> are new because of this, and useful without it:</p>

      <ul>
        <li>
          <strong>Reply readers.</strong> <code>glove.addReplyReader()</code> takes part of what an agent writes out
          of its reply before anyone reads it. A chat never shows a half-written description, and a voice pipeline
          never reads one aloud.
        </li>
        <li>
          <strong>Host tool calls.</strong> <code>glove.runToolCall()</code> runs one of the agent&apos;s tools
          outside its loop, with the same checks, for a button that somebody presses.
        </li>
      </ul>

      <h2 id="limits">Where it doesn&apos;t fit</h2>

      <ul>
        <li>
          For a component you wrote and an answer the turn waits for, <code>pushAndWait</code> stays the simpler
          choice. The display stack works as before, also next to terminals, and Glove still asks for permissions
          through it. <Link href="/docs/terminals#display-stack">Coming from the display stack</Link> says what
          becomes what.
        </li>
        <li>
          A speech-to-speech model says everything it writes. On such a call the agent opens terminals with a tool
          instead, and your app shows them next to the call.
        </li>
        <li>
          Neither package keeps anything until you say where. There is no default store, because one in memory would
          lose the answers at the first restart, and nobody would notice before that. Both come with one that keeps
          files, for a single machine.
        </li>
        <li>
          Whoever has a link can open it. Your <code>access</code> function decides what they get, so give a
          stranger less than the owner.
        </li>
      </ul>

      <h2 id="start">Start here</h2>

      <CodeBlock language="bash" code={`pnpm add glove-terminals glove-caches   # both come with glove-foundry`} />

      <ul>
        <li>
          <Link href="/docs/terminals">Terminals</Link> and <Link href="/docs/caches">Caches</Link>: the whole
          setup for an agent of your own, and every option
        </li>
        <li>
          <Link href="/foundry/docs/terminals">Terminals and caches in Foundry</Link>: a few lines in the
          application, and links that work while no agent runs
        </li>
        <li>
          The specifications, for clients and hosts in other languages:{" "}
          <a href={`${SOURCE}/glove-terminals/docs/terminals.md`} target="_blank" rel="noopener noreferrer">
            terminals
          </a>{" "}
          and{" "}
          <a href={`${SOURCE}/glove-caches/docs/caches.md`} target="_blank" rel="noopener noreferrer">caches</a>
        </li>
      </ul>
    </div>
  );
}
