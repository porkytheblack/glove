import Link from "next/link";
import { CodeBlock } from "@/components/code-block";
import { FactoryFolder, FactoryPipeline, FactoryStages } from "@/components/factory-diagrams";

export const metadata = {
  title: "Factories",
  description:
    "Agents written in YAML, with the fields of defineAgent: models, prompts, tools, installed apps, playbooks, schedules, workers and stages. One file can define several agents.",
};

export default function FactoriesPage() {
  return (
    <article className="docs-content">
      <span className="foundry-doc-kicker">Build agents</span>
      <h1>Factories</h1>
      <p className="blog-lede">
        A factory is a <code>factory.yaml</code> that defines agents. It has the fields of{" "}
        <Link href="/foundry/docs/composition"><code>defineAgent</code></Link>, for one agent or
        for several that belong together, and takes the place of their <code>agent.ts</code>{" "}
        files.
      </p>
      <p>
        To make one, follow <Link href="/foundry/docs/factories/tutorial">Build a factory</Link>.
        To look up a field, open the <Link href="/foundry/docs/factories/spec">factory format</Link>.
      </p>

      <h2 id="example">What one looks like</h2>
      <CodeBlock filename="agents/support/factory.yaml" language="yaml" code={`models:
  balanced: { provider: anthropic, model: claude-sonnet-5-6 }
  fast: { provider: anthropic, model: claude-haiku-5-5 }

agents:
  desk:
    description: A support agent for one company
    model: balanced
    systemPrompt: You are support for {{context.company}}.
    tools: [find-ticket]                 # every desk has these
    components: [gmail]                  # what a desk can have as well
    installations:                       # what a new desk starts with
      - { app: helpdesk, config: { queue: billing } }
    playbooks:
      - name: new-tickets
        transmission: tickets
        match: { event: ticket-created }
        directives: [{ action: answer, instruction: Draft an answer. }]
    schedules:
      - { name: morning, cron: 30 8 * * 1-5, message: Say which tickets matter today. }
    durableSubagents:
      bug-writer: { agent: bug-writer }

  bug-writer:
    description: Files one clear issue for each bug
    model: fast
    systemPrompt: Check that nobody has reported it yet, then file it.
    tools: [find-ticket, file-issue]`} />
      <p>
        This defines two agents, <code>support/desk</code> and <code>support/bug-writer</code>:
        the folder, then the name in the file. An agent called <code>support</code> would have
        the route <code>support</code>.
      </p>
      <FactoryPipeline />

      <h2 id="why">When to use one</h2>
      <ul>
        <li><strong>Most of an agent is description.</strong> Who it is, what it can use, when it acts. In YAML, somebody who doesn&apos;t write TypeScript can read that and change it.</li>
        <li><strong>Agents that belong together are in one place.</strong> A desk and the worker it hands bugs to are one file, and share their models and defaults.</li>
        <li><strong>A program can write it.</strong> An agent or a form in your product can produce a factory, and <code>npx glove-foundry check</code> says what is wrong with it.</li>
      </ul>
      <p>
        Use an <code>agent.ts</code> for an agent that is mostly logic. A project can have both,
        and they can hand work to each other.
      </p>

      <h2 id="files">Which files go where</h2>
      <p>
        A factory names definitions by their file name: <code>find-ticket</code> is{" "}
        <code>tools/find-ticket.tool.ts</code>. Tools, apps, transmissions and the rest are the
        same files, in the same folders, as for an <code>agent.ts</code>.
      </p>
      <CodeBlock filename="folder" language="text" code={`my-project/
  foundry.application.ts                    # optional: database, accounts, routes, who may call
  agents/
    support/
      factory.yaml                          # support/desk and support/bug-writer
      tools/find-ticket.tool.ts
      tools/file-issue.tool.ts
      apps/helpdesk.app.ts                  # its tools, its transmissions
      apps/gmail.app.ts
      transmissions/tickets.transmission.ts
      events/ticket-created.event.ts
      actions/answer.action.ts
      promises.md                           # a text for { from: ./promises.md }
    research/
      agent.ts                              # an agent in code, beside them`} />
      <FactoryFolder />
      <p>
        An app is written once, in its own file: its tools, what comes in and goes out, and how
        it signs in. The factory says which agents have it. Accounts work as they do for every
        agent: you <Link href="/foundry/docs/capabilities">install an app with an account</Link>,
        and <code>accountSessions</code> or your application opens it. For values from code, such
        as an <code>accountSessions</code> function, write{" "}
        <code>{"{ from: ./sessions.ts, export: open }"}</code>.
      </p>

      <h2 id="agents">Agents are still data</h2>
      <p>
        <code>desk</code> is a kind of agent. Acme&apos;s desk is an agent with an id, a{" "}
        <code>context</code> and installations of its own, which you create as for any other
        definition:
      </p>
      <CodeBlock filename="app/sign-up.ts" language="typescript" code={`import { createFoundryClient } from "glove-foundry/client";

const foundry = createFoundryClient({ baseUrl: "http://127.0.0.1:4141" });

export const deskFor = (company: string) =>
  foundry.agent("support/desk").create({ workspaceId: company, context: { company } });`} />
      <p>
        It starts with what the factory lists under <code>installations</code>. Texts can have{" "}
        <Link href="/foundry/docs/factories/spec#places">places</Link> such as{" "}
        <code>{"{{context.company}}"}</code>, which are filled from the agent&apos;s data for each
        run.
      </p>

      <h2 id="environment">Environment variables</h2>
      <p>
        Foundry is to a factory what the Docker daemon is to a Dockerfile: the file says what
        there is to run, and whoever runs it passes down the environment. A factory lists the
        variables that it takes in <code>env</code>, with a default or without one, and uses
        them anywhere in the file.
      </p>
      <CodeBlock filename="agents/support/factory.yaml" language="yaml" code={`env:
  HELPDESK_KEY:                      # has to be given
  MODEL: claude-sonnet-5-6           # what it is when nobody gives another one

agents:
  desk:
    description: A support agent
    model: { provider: anthropic, model: "{{env.MODEL}}" }
    systemPrompt: You are support.
    tools: [find-ticket]             # reads process.env.HELPDESK_KEY`} />
      <p>
        It gets what you give it in <code>foundry.config.ts</code>, by the folder of the
        factory, and nothing else that Foundry has:
      </p>
      <CodeBlock filename="foundry.config.ts" language="typescript" code={`import { defineConfig } from "glove-foundry/config";

export default defineConfig({
  factories: {
    support: { env: { HELPDESK_KEY: process.env.SUPPORT_HELPDESK_KEY } },
  },
});`} />
      <p>
        The factory at the root of a project is called <code>&quot;.&quot;</code> there. A factory
        that misses a variable can&apos;t be used, and <code>npx glove-foundry check</code> says
        which. It also warns when a tool of the factory reads a variable that isn&apos;t in{" "}
        <code>env</code>. The other factories go on. Models that a factory names by provider use Foundry&apos;s own
        key, so there is none to give. What differs from one agent to the next is no variable but
        data of the agent, such as <code>{"{{context.company}}"}</code>. The{" "}
        <Link href="/foundry/docs/factories/spec#environment">factory format</Link> has the rest.
      </p>

      <h2 id="registries">Registries</h2>
      <p>
        Tools, apps, MCP servers and transmissions don&apos;t have to belong to an agent. A project
        can be a registry of them, with a <code>factory.yaml</code> at its root that makes agents
        of any of them. A registry can also be somebody else&apos;s, installed as a package.
      </p>
      <CodeBlock filename="folder" language="text" code={`my-project/
  foundry.config.ts
  factory.yaml                              # desk and reviewer
  registry/
    tools/search-web.tool.ts                # host:search-web
    transmissions/pull-requests.transmission.ts
  node_modules/@acme/registry/
    apps/github.app.js                      # acme:github`} />
      <p>
        <code>foundry.config.ts</code> gives each registry the name that factories use.{" "}
        <code>host</code> is the project&apos;s own, and is the <code>host</code> folder when you
        don&apos;t name one:
      </p>
      <CodeBlock filename="foundry.config.ts" language="typescript" code={`import { defineConfig } from "glove-foundry/config";

export default defineConfig({
  registries: {
    host: "./registry",
    acme: { from: "@acme/registry", env: { GITHUB_KEY: process.env.GITHUB_KEY } },
  },
});`} />
      <CodeBlock filename="factory.yaml" language="yaml" code={`agents:
  desk:
    description: Answers questions
    model: { provider: anthropic, model: claude-sonnet-5-6 }
    systemPrompt: Answer, and leave pull requests to the reviewer.
    tools: [host:search-web]
    delegates: [{ agent: reviewer }]
  reviewer:
    description: Reviews pull requests
    model: { provider: anthropic, model: claude-sonnet-5-6 }
    systemPrompt: Review what is new in {{installations.github.config.repo}}.
    installations: [{ app: acme:github, config: { repo: acme/shop } }]`} />
      <ul>
        <li>The agents of a factory at the root have their names alone, here <code>desk</code> and <code>reviewer</code>. A project can have an <code>agents</code> folder as well, and all of its factories use the same registries.</li>
        <li><code>tools/look-up.tool.ts</code> at the root belongs to the factory there, and finds the variables that this factory is given. <code>host/tools/look-up.tool.ts</code> belongs to the project: every factory can name it, as <code>host:look-up</code>, and it finds the variables that Foundry has.</li>
        <li>A folder of the project has Foundry&apos;s environment. A package has the variables that you give it and no others. The factory has neither their code nor their keys.</li>
        <li>A factory can only be used where the registries have what it names, and otherwise says what is missing.</li>
        <li>Whose account an app uses belongs to the <em>agent</em>, as for any installation, so one factory works for many people: see <Link href="/foundry/docs/applications">Applications</Link> for accounts.</li>
      </ul>
      <p>
        A package that is a registry has the same files in the same folders, compiled to
        JavaScript, and <code>glove-foundry</code> in its <code>peerDependencies</code>. When the
        folders aren&apos;t at its top, <code>package.json</code> says where they are:
      </p>
      <CodeBlock filename="package.json" language="json" code={`{
  "name": "@acme/registry",
  "version": "1.0.0",
  "type": "module",
  "files": ["dist"],
  "foundry": { "registry": "./dist" },
  "peerDependencies": { "glove-foundry": ">=0.19.0" }
}`} />

      <h2 id="add">Add a factory while Foundry runs</h2>
      <p>
        Say in <code>foundry.application.ts</code> where Foundry keeps the factories that are
        added to it:
      </p>
      <CodeBlock filename="foundry.application.ts" language="typescript" code={`import { defineApplication, FileFoundryDataAdapter, fileConversations } from "glove-foundry";

export default defineApplication({
  name: "support",
  data: new FileFoundryDataAdapter({ file: ".foundry/data/foundry.json" }),
  conversationStore: fileConversations({ directory: ".foundry/data/conversations" }),
  factories: { folder: ".foundry/factories" },
});`} />
      <p>
        <code>data</code> and <code>conversationStore</code> keep agents and conversations where
        a project without this file keeps them. Without the two, they are in memory and gone
        when Foundry stops.
      </p>
      <p>Then add one from the command line, or from your code:</p>
      <CodeBlock filename="terminal" language="bash" code={`npx glove-foundry add ./reviewer --check --env TEAM=web    # what is wrong with it, and add nothing
npx glove-foundry add ./reviewer --env TEAM=web --env HELPDESK_KEY
npx glove-foundry list                                     # the factories that are there, and their agents
npx glove-foundry remove reviewer`} />
      <p>
        In a project&apos;s folder, these find Foundry by the <code>server</code> of its{" "}
        <code>foundry.config.ts</code>. <code>--env HELPDESK_KEY</code> without a value passes on
        what your terminal or <code>.env.local</code> has. For a Foundry that runs elsewhere, use{" "}
        <code>--url</code> and <code>--token</code>.
      </p>
      <CodeBlock filename="app/factories.ts" language="typescript" code={`import { createFoundryClient } from "glove-foundry/client";

const foundry = createFoundryClient({ baseUrl: "http://127.0.0.1:4141" });

export const addReviewer = (yaml: string) =>
  foundry.addFactory({ name: "reviewer", files: { "factory.yaml": yaml }, env: { TEAM: "web" } });`} />
      <ul>
        <li>It is read and checked first. When something is wrong, you get all of it, and nothing changes.</li>
        <li>One with the name of an earlier one replaces that. It keeps the variables that you leave out, and an empty value takes one away. Runs that have begun finish as they were, and the next ones use the new version.</li>
        <li>The agents of a factory that is removed stay in the data and rest, until one with its name is added again. So do those of a factory that can&apos;t be used when Foundry starts. With a <Link href="/foundry/docs/persistence#run-queue"><code>runQueue</code></Link> that lasts, messages that already waited for them wait on until then.</li>
        <li>It is there again after a restart. The folder also has the values of its variables, so it needs to last and to be private.</li>
        <li>It brings YAML and texts, and uses the code that is in registries. <code>factories: {"{ folder, code: true }"}</code> lets it bring code too, which then runs as the user that Foundry runs as.</li>
        <li>Without <Link href="/foundry/docs/deploy"><code>requestAuthorization</code></Link>, this works from the same computer only.</li>
      </ul>

      <h2 id="stages">Stages, such as onboarding</h2>
      <p>
        Many agents have to get to know somebody before they can work for them. A factory can
        divide an agent&apos;s life into stages, each with instructions, tools, goals, schedules
        and playbooks of its own.
      </p>
      <CodeBlock filename="agents/support/factory.yaml" language="yaml" code={`agents:
  desk:
    stages:
      welcome:
        systemPrompt: Find out how this company does support. Ask one question at a time.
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
        schedules:
          - { name: week, cron: 0 16 * * 5, message: Sum up what customers asked about. }`} />
      <FactoryStages />

      <h2 id="run">Check and run it</h2>
      <CodeBlock filename="terminal" language="bash" code={`npx glove-foundry check    # what is wrong, with the lines, or what the agents have
npx glove-foundry dev      # run the project, and again after each change
npx glove-foundry start    # run it in production`} />
      <p>
        The project&apos;s <code>package.json</code> needs{" "}
        <code>&quot;type&quot;: &quot;module&quot;</code>. It needs no{" "}
        <code>foundry.application.ts</code> to run: without one, agents and conversations are
        kept in files under <code>.foundry/data</code>, which suits one machine. Add the file for
        a database, accounts, routes, and to decide who may call the API: see{" "}
        <Link href="/foundry/docs/applications">Applications</Link>. From then on they are kept
        where its <code>data</code> and <code>conversationStore</code> say.
      </p>
      <p>
        A factory that can&apos;t be used doesn&apos;t stop the others. When no agent is left,
        Foundry doesn&apos;t start and says why. Agents whose name in the file you changed, or
        whose factory you deleted, rest: Foundry lists them when it starts, and they go on when
        there is an agent with that name again.
      </p>
      <p>
        In production, a change to a factory of the project counts after a restart, as a change
        to code does. One that you <a href="#add">added</a> is replaced while Foundry runs.
      </p>
    </article>
  );
}
