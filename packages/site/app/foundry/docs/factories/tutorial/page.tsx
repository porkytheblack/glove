import Link from "next/link";
import { CodeBlock } from "@/components/code-block";
import { FactoryFolder, FactoryStages } from "@/components/factory-diagrams";

export const metadata = {
  title: "Build a factory",
  description:
    "From an empty folder to two agents written in YAML: a first agent, tools, an app, an event that wakes it, a second agent, a schedule, and an onboarding stage with goals.",
};

export default function FactoryTutorialPage() {
  return (
    <article className="docs-content">
      <span className="foundry-doc-kicker">Build agents / Factories</span>
      <h1>Build a factory</h1>
      <p className="blog-lede">
        From an empty folder to a support desk: an agent for each company, which gets to know
        its company first, looks up tickets, answers new ones, and hands bugs to a second agent.
        The agents are written in YAML, and what they do in the world in TypeScript.
      </p>
      <p>
        Each step adds to the project of the step before, and it runs after every one of them.
        You need Node 22.13 or later and an API key of a model provider. The{" "}
        <Link href="/foundry/docs/factories/spec">factory format</Link> lists every field.
      </p>

      <h2 id="first-agent">1. A first agent</h2>
      <p>Make a folder, and install Foundry and what the code of your tools uses.</p>
      <CodeBlock filename="terminal" language="bash" code={`mkdir support && cd support
npm init -y && npm pkg set type=module
npm install glove-foundry glove-core effect zod
mkdir -p agents/support
echo "ANTHROPIC_API_KEY=your-key" > .env.local
printf "node_modules\\n.foundry\\n.env.local\\n" > .gitignore`} />
      <p>Then write the agent.</p>
      <CodeBlock filename="agents/support/factory.yaml" language="yaml" code={`models:
  balanced: { provider: anthropic, model: claude-sonnet-5-6 }

defaults:
  model: balanced

agents:
  desk:
    description: A support agent for one company
    systemPrompt: |
      You are support for {{context.company}}.
      Answer in one or two sentences.`} />
      <p>
        <code>agents</code> has one agent so far, <code>desk</code>. The fields are those of{" "}
        <Link href="/foundry/docs/composition"><code>defineAgent</code></Link>.{" "}
        <code>models</code> gives a model a name, and <code>defaults</code> is for every agent
        that doesn&apos;t say otherwise. <code>{"{{context.company}}"}</code> is filled from the
        data of the agent that runs.
      </p>
      <CodeBlock filename="terminal" language="bash" code={`npx glove-foundry check
# agents/support/factory.yaml
#   support/desk  A support agent for one company

npx glove-foundry dev`} />
      <p>
        <code>check</code> reads the file without running anything, and lists what is wrong with
        the line it is on. <code>dev</code> runs the project, and starts again when you change a
        file. Conversations and agents are kept in <code>.foundry/data</code>.
      </p>

      <h2 id="an-agent">2. An agent for a company</h2>
      <p>
        The file defines a kind of agent. Each company gets an agent of its own, which is data.
        Create one from a second terminal:
      </p>
      <CodeBlock filename="terminal" language="bash" code={`curl -s http://127.0.0.1:4141/api/agent-instances \\
  -H 'content-type: application/json' \\
  -d '{ "definitionId": "support/desk", "id": "acme-desk", "context": { "company": "Acme" } }'`} />
      <p>
        <code>support/desk</code> is the folder and the name in the file. Open{" "}
        <code>http://127.0.0.1:4141</code>, go to <strong>Chat</strong>, pick{" "}
        <code>acme-desk</code> and write to it. It answers for Acme. In your own application you
        create agents with the <Link href="/foundry/docs/runtime">typed client</Link>.
      </p>
      <p>
        An agent without a <code>company</code> fails its run and says that{" "}
        <code>context.company</code> is missing. When a text can do without, give it something to
        say: <code>{"{{context.company ?? our company}}"}</code>.
      </p>

      <h2 id="tool">3. A tool</h2>
      <p>
        What an agent can do is code, in a file of its own. The name of the file is what the
        factory calls it.
      </p>
      <CodeBlock filename="lib/tickets.ts" language="typescript" code={`export const tickets = [
  { id: "T-1", company: "Acme", text: "The invoice has the wrong address." },
  { id: "T-2", company: "Acme", text: "Saving a draft closes the app." },
];`} />
      <CodeBlock filename="agents/support/tools/find-ticket.tool.ts" language="typescript" code={`import type { GloveFoldArgs } from "glove-core";
import { z } from "zod";
import { tickets } from "../../../lib/tickets.js";

const inputSchema = z.object({ words: z.string() });

const findTicket: GloveFoldArgs<z.infer<typeof inputSchema>> = {
  name: "find_ticket",
  description: "Find tickets by a word in them",
  inputSchema,
  async do({ words }) {
    const found = tickets.filter(({ text }) => text.toLowerCase().includes(words.toLowerCase()));
    return { status: "success", data: found };
  },
};

export default findTicket;`} />
      <CodeBlock filename="agents/support/factory.yaml" language="yaml" code={`agents:
  desk:
    tools: [find-ticket]`} />
      <p>
        The lines go into the agent you have. From here on, each step shows only what it adds,
        and the <a href="#whole">whole file</a> is at the end. Ask <code>acme-desk</code> about
        invoices, and look at the run in the inspector to see the call.
      </p>
      <FactoryFolder />

      <h2 id="app">4. An app</h2>
      <p>
        <code>tools</code> is for what every desk has. An app is something that each agent has
        or hasn&apos;t, with settings of its own.
      </p>
      <CodeBlock filename="agents/support/apps/helpdesk.app.ts" language="typescript" code={`import { appendFile } from "node:fs/promises";
import { Effect } from "effect";
import { defineApp } from "glove-foundry";
import { z } from "zod";
import tickets from "../transmissions/tickets.transmission.js";

export default defineApp({
  description: "The helpdesk that tickets come from",
  config: z.object({ queue: z.enum(["billing", "general"]) }),
  inbound: [tickets],
  install: ({ installation }) =>
    Effect.succeed({
      tools: [{
        name: "comment",
        description: "Write a comment on a ticket",
        inputSchema: z.object({ id: z.string(), text: z.string() }),
        async do({ id, text }: { id: string; text: string }) {
          const { queue } = installation.config as { queue: string };
          await appendFile("comments.txt", \`[\${queue}] \${id}: \${text}\\n\`);
          return { status: "success" as const, data: "Written." };
        },
      }],
    }),
});`} />
      <CodeBlock filename="agents/support/transmissions/tickets.transmission.ts" language="typescript" code={`import { Effect, Schema } from "effect";
import { defineTransmission } from "glove-foundry";
import created from "../events/ticket-created.event.js";

export default defineTransmission({
  name: "Tickets",
  description: "Tickets as they come in",
  events: [created],
  inbound: {
    config: Schema.Struct({}),
    event: Schema.Struct({ id: Schema.String, text: Schema.String }),
    classify: () => Effect.succeed(created),
  },
});`} />
      <CodeBlock filename="agents/support/events/ticket-created.event.ts" language="typescript" code={`import { defineTransmissionEvent } from "glove-foundry";

export default defineTransmissionEvent({
  direction: "inbound",
  description: "Somebody opened a ticket.",
});`} />
      <CodeBlock filename="agents/support/factory.yaml" language="yaml" code={`agents:
  desk:
    installations:
      - { app: helpdesk, config: { queue: billing } }`} />
      <p>
        <code>installations</code> is what a new agent starts with. <code>acme-desk</code> was
        there before, so it doesn&apos;t have the app. Create another one, which does:
      </p>
      <CodeBlock filename="terminal" language="bash" code={`curl -s http://127.0.0.1:4141/api/agent-instances \\
  -H 'content-type: application/json' \\
  -d '{ "definitionId": "support/desk", "id": "bolt-desk", "context": { "company": "Bolt" } }'`} />
      <p>
        An app that an agent can have, and doesn&apos;t start with, goes in{" "}
        <code>components: [gmail]</code>. How an app signs in is up to the app and your
        application: see <Link href="/foundry/docs/capabilities">Capabilities</Link>.
      </p>

      <h2 id="event">5. An event that wakes it</h2>
      <p>
        The app brought a transmission along: how tickets come in. What the agent does about one
        is a playbook, and that is part of the agent.
      </p>
      <CodeBlock filename="agents/support/actions/answer.action.ts" language="typescript" code={`import { definePlaybookAction } from "glove-foundry";

export default definePlaybookAction({ description: "Answer a ticket" });`} />
      <CodeBlock filename="agents/support/factory.yaml" language="yaml" code={`agents:
  desk:
    playbooks:
      - name: new-tickets
        transmission: tickets
        match: { event: ticket-created }
        directives:
          - action: answer
            instruction: Answer the ticket for {{context.company}} with a comment.`} />
      <p>
        A new agent has its playbooks from the start. <code>bolt-desk</code> is older than this
        one and gets it with its next message, so write to it once. Then open a <Link href="/foundry/docs/applications#inbound-flow">route</Link> for
        tickets, and send one:
      </p>
      <CodeBlock filename="terminal" language="bash" code={`curl -s -X PUT http://127.0.0.1:4141/api/routes \\
  -H 'content-type: application/json' \\
  -d '{ "id": "tickets-in", "direction": "inbound", "transmissionId": "tickets", "visibility": "workspace", "enabled": true, "config": {} }'

curl -s http://127.0.0.1:4141/api/transmissions/tickets-in/fire \\
  -H 'content-type: application/json' \\
  -d '{ "eventId": "1", "threadKey": "T-3", "raw": { "id": "T-3", "text": "How do I change my address?" } }'`} />
      <p>
        The agent&apos;s comment is in <code>comments.txt</code>, and the run is in the
        inspector. In a real application the route is in <code>foundry.application.ts</code>,
        and the helpdesk calls that address.
      </p>

      <h2 id="second-agent">6. A second agent</h2>
      <p>A bug needs somebody who files it well. That is another agent in the same file.</p>
      <CodeBlock filename="agents/support/tools/file-issue.tool.ts" language="typescript" code={`import { appendFile } from "node:fs/promises";
import type { GloveFoldArgs } from "glove-core";
import { z } from "zod";

const inputSchema = z.object({ title: z.string(), steps: z.string() });

const fileIssue: GloveFoldArgs<z.infer<typeof inputSchema>> = {
  name: "file_issue",
  description: "File an issue for the developers",
  inputSchema,
  async do({ title, steps }) {
    await appendFile("issues.txt", \`\${title}\\n\${steps}\\n\\n\`);
    return { status: "success", data: "Filed." };
  },
};

export default fileIssue;`} />
      <CodeBlock filename="agents/support/factory.yaml" language="yaml" code={`agents:
  desk:
    durableSubagents:
      bug-writer: { agent: bug-writer }

  bug-writer:
    description: Files one clear issue for each bug
    systemPrompt: Check with find_ticket whether others have the same bug, then file one issue.
    tools: [find-ticket, file-issue]`} />
      <p>
        With <code>durableSubagents</code> each desk has a bug writer of its own, which Foundry
        creates when it is first needed. Tell <code>bolt-desk</code> that saving a draft closes
        the app. It hands the bug over, goes on with you, and hears back when the issue is in{" "}
        <code>issues.txt</code>.
      </p>

      <h2 id="schedule">7. A time of day</h2>
      <CodeBlock filename="agents/support/factory.yaml" language="yaml" code={`agents:
  desk:
    schedules:
      - name: morning
        cron: 30 8 * * 1-5
        timezone: "{{context.timezone ?? UTC}}"
        message: Say which tickets matter today, the most urgent first.`} />
      <p>
        A new agent has its schedules from the start too, and an older one gets them with its
        next message. Two braces at the
        beginning of a value need quotes around it, because a brace means something in YAML.
      </p>

      <h2 id="onboarding">8. Getting to know the company first</h2>
      <p>
        A new desk doesn&apos;t know its company yet. Give it a stage for that, with goals that
        have to be settled before it goes on.
      </p>
      <CodeBlock filename="agents/support/factory.yaml" language="yaml" code={`agents:
  desk:
    stages:
      welcome:
        systemPrompt: |
          You are new here. Find out how this company does support.
          Ask one question at a time.
        until: You know who their customers are and what you may promise them.
        goals:
          program:
            goals:
              - key: company
                title: Know the company
                objective: Learn enough to answer its customers
                items:
                  - { key: customers, label: Who the customers are }
                  - { key: promises, label: What support may promise }
      everyday:
        systemPrompt: You know the company. Answer its customers.
        schedules:
          - name: week
            cron: 0 16 * * 5
            message: Sum up what customers asked about this week.`} />
      <p>
        A new agent is in the first stage. It has everything that the agent always has, and what
        the stage adds. When the goals are settled, it calls <code>next_stage</code>, and the
        next message finds it in <code>everyday</code>. Which stage an agent is in is data too:{" "}
        <code>context.stage</code>.
      </p>
      <FactoryStages />

      <h2 id="code">9. When YAML isn&apos;t enough</h2>
      <p>
        <code>from</code> takes a value from another file, for any field. A long prompt can be a
        Markdown file. A function gets the agent for each run, as it does in{" "}
        <code>defineAgent</code>.
      </p>
      <CodeBlock filename="agents/support/promises.md" language="markdown" code={`Never promise a refund. Say that somebody will look at it by tomorrow.
Sign as "Support, {{context.company}}".`} />
      <CodeBlock filename="agents/support/hours.ts" language="typescript" code={`import type { AgentAssemblyContext, FoundryAgentDefinition } from "glove-foundry";

/** Shorter runs for companies on the free plan. */
export const turns = (_agent: FoundryAgentDefinition, { agentInstance }: AgentAssemblyContext) =>
  agentInstance.context.plan === "free" ? 5 : 20;`} />
      <CodeBlock filename="agents/support/factory.yaml" language="yaml" code={`agents:
  desk:
    maxTurns: { from: ./hours.ts, export: turns }
    skills:
      - name: promises
        description: What to promise a customer, and how to sign
        exposeToAgent: true
        instructions: { from: ./promises.md }`} />
      <p>
        An agent that is mostly logic is better off in an <code>agent.ts</code>. Both kinds can
        be in one project, and hand work to each other.
      </p>

      <h2 id="whole">The whole file</h2>
      <CodeBlock filename="agents/support/factory.yaml" language="yaml" code={`models:
  balanced: { provider: anthropic, model: claude-sonnet-5-6 }

defaults:
  model: balanced

agents:
  desk:
    description: A support agent for one company
    systemPrompt: |
      You are support for {{context.company}}.
      Answer in one or two sentences.
    maxTurns: { from: ./hours.ts, export: turns }
    tools: [find-ticket]
    skills:
      - name: promises
        description: What to promise a customer, and how to sign
        exposeToAgent: true
        instructions: { from: ./promises.md }
    installations:
      - { app: helpdesk, config: { queue: billing } }
    playbooks:
      - name: new-tickets
        transmission: tickets
        match: { event: ticket-created }
        directives:
          - action: answer
            instruction: Answer the ticket for {{context.company}} with a comment.
    schedules:
      - name: morning
        cron: 30 8 * * 1-5
        timezone: "{{context.timezone ?? UTC}}"
        message: Say which tickets matter today, the most urgent first.
    durableSubagents:
      bug-writer: { agent: bug-writer }
    stages:
      welcome:
        systemPrompt: |
          You are new here. Find out how this company does support.
          Ask one question at a time.
        until: You know who their customers are and what you may promise them.
        goals:
          program:
            goals:
              - key: company
                title: Know the company
                objective: Learn enough to answer its customers
                items:
                  - { key: customers, label: Who the customers are }
                  - { key: promises, label: What support may promise }
      everyday:
        systemPrompt: You know the company. Answer its customers.
        schedules:
          - name: week
            cron: 0 16 * * 5
            message: Sum up what customers asked about this week.

  bug-writer:
    description: Files one clear issue for each bug
    systemPrompt: Check with find_ticket whether others have the same bug, then file one issue.
    tools: [find-ticket, file-issue]`} />

      <h2 id="next">Where to go from here</h2>
      <ul>
        <li><Link href="/foundry/docs/factories/spec">Factory format</Link>: every field, with examples.</li>
        <li><Link href="/foundry/docs/factories#environment">Environment variables</Link>: a real helpdesk needs a key. List it in the factory&apos;s <code>env</code> and pass it on in <code>foundry.config.ts</code>. The tools of a factory don&apos;t find what is only in <code>.env.local</code>.</li>
        <li><Link href="/foundry/docs/factories#registries">Registries</Link>: tools and apps that several factories share, from the project or from a package, and a <code>factory.yaml</code> at the root of the project.</li>
        <li><Link href="/foundry/docs/factories#add">Add a factory while Foundry runs</Link>, from the command line or from your product.</li>
        <li><Link href="/foundry/docs/applications">Applications</Link>: a <code>foundry.application.ts</code> with a database, accounts, routes and who may call the API. Once you have one, it says where data is kept, so give it <code>data</code> and a <code>conversationStore</code>.</li>
        <li><Link href="/foundry/docs/deploy">Deploy</Link>: <code>npx glove-foundry start</code> runs a project with factories like any other. Run <code>npx glove-foundry check</code> in CI; it fails when a factory can&apos;t be used.</li>
      </ul>
    </article>
  );
}
