// What the page "Factory format" lists, as plain data. A test in
// packages/glove-foundry/tests/factories holds it against the schema and
// reads every example.

/** Its name, what it holds and what it means. Code stands in backticks. */
export type Field = readonly [name: string, holds: string, meaning: string];

export interface Section {
  readonly id: string;
  readonly title: string;
  readonly intro: string;
  readonly fields?: ReadonlyArray<Field>;
  readonly notes?: ReadonlyArray<string>;
  /** Fields of one agent, or a whole file when it begins with `env:`, `agents:` or `models:`. */
  readonly example?: string;
}

export const SECTIONS: ReadonlyArray<Section> = [
  {
    id: "file",
    title: "The file",
    intro: "A factory is a file called `factory.yaml` or `factory.yml`, in a folder under `agents/` or at the root of the project. These are its keys.",
    fields: [
      ["agents", "agents by name", "Required. Each one becomes a definition. A name has lowercase letters, digits and hyphens, and begins with a letter."],
      ["models", "models by name", "What `model` can name: options of `createAdapter`, `{ from }`, or the name of another model."],
      ["defaults", "fields of an agent", "For every agent that doesn't have the field itself. All fields but `stages` and `durableSubagents`."],
      ["env", "variables by name, [see below](#environment)", "What the factory takes from whoever runs it."],
      ["description", "text", "What the agents of this file are for. For whoever reads it."],
    ],
    notes: [
      "The route of an agent is the folder, then its name: `desk` in `agents/support/factory.yaml` is `support/desk`. An agent that is called what the folder is has the folder's own route: `support` in that file is `support`.",
      "The agents of the factory at the root of the project have no folder in front: `desk` in `factory.yaml` is `desk`.",
      "An `agent.ts` and a factory can't define the same route. They can stand next to each other in one project, and in one folder.",
    ],
    example: `models:
  balanced: { provider: anthropic, model: claude-sonnet-5-6 }
  fast: { provider: anthropic, model: claude-haiku-5-5 }

defaults:
  model: balanced

agents:
  desk:
    description: A support agent
    systemPrompt: You are support.
  sorter:
    description: Sorts tickets
    model: fast
    systemPrompt: Say which queue a ticket belongs in.`,
  },
  {
    id: "names",
    title: "Names, paths and from",
    intro: "A factory points to code in one of four ways.",
    fields: [
      ["name", "`helpdesk`", "A definition in the factory's folder, by the name of its file: `helpdesk` is `apps/helpdesk.app.ts`. Files are found as they are for an `agent.ts` in that folder."],
      ["path", "`../shared/apps/helpdesk.app.ts`", "A definition from another folder of the project, by its file. A path begins with `./` or `../` and is relative to the factory."],
      ["registry", "`host:github`, `acme:github`", "A definition in a [registry](/foundry/docs/factories#registries), by the registry's name and the name of its file: `host:github` is `host/apps/github.app.ts` of the project, and `acme:github` is `apps/github.app.js` of the package that is called `acme`. It can be an app, a tool, an MCP server, a transmission, an event, a predicate or an action. The factory can only be used where it is there."],
      ["from", "`{ from: ./prompt.md }`, `{ from: ./tools.ts, export: botTools }`", "Any other value. A `.md` or `.txt` file is a text. From a module it is the `export` that you name, or the default export."],
    ],
    notes: [
      "A function that `from` leads to is used as the field's resolver: it gets `(agent, context)` for each run, as it does in `defineAgent`.",
      "Every list takes `{ from }` in place of the list or among its entries. An export that is a list adds all of its entries.",
      "`{ from: ../research/factory.yaml, export: reader }` is an agent of another factory, for `durableSubagents`.",
    ],
  },
  {
    id: "agent",
    title: "Agent",
    intro: "The fields of `defineAgent`, by their own names. `description` is required, and so are `model` and `systemPrompt` unless `run`, `handler` or `spawn` takes their place.",
    fields: [
      ["description", "text", "What the agent is for."],
      ["tags", "list of texts", "For the inspector and the API."],
      ["model", "a name from `models`, options of `createAdapter`, or `{ from }`", "`{ provider, model }` and any other option of `createAdapter`. The key comes from the provider's environment variable, such as `ANTHROPIC_API_KEY`."],
      ["systemPrompt", "text or `{ from }`", "What the agent is told. It can have [places](#places)."],
      ["tools", "list of tools", "Tools that every agent of this kind has, from `*.tool.ts` files. A tool that is made for each installation goes in `installations`."],
      ["components", "list of names", "The catalogue: tools, apps, MCP servers, memory, layers and subscribers that an agent can have. What the other fields name is in it already."],
      ["installations", "list, [see below](#installations)", "What a new agent has installed when it is created without `installations` of its own."],
      ["skills", "list, [see below](#skills)", "Instructions the agent loads when it needs them."],
      ["subagents", "list, [see below](#subagents)", "Helpers for one task at a time, within a run."],
      ["delegates", "list of `{ agent, description }`", "Agents to hand work to. `agent` is one of this file, or a route."],
      ["durableSubagents", "workers by name, [see below](#durable-subagents)", "Workers that the agent owns, with a memory of their own."],
      ["mesh", "`true`, or `{ waitMs, peers, link, mount, include, filter }`", "Messages between agents of one workspace. All but `waitMs` are `{ from }`."],
      ["memory", "list of names, or `{ profile, config }`", "Memory profiles, from `*.memory.ts` files."],
      ["goals", "`{ program, scope, adapter }`, [see below](#goals)", "What the agent is there to get done, and how far it is."],
      ["facts", "`{ from }`", "What `defineFacts` returns."],
      ["forms", "`{ from }`", "A list of what `defineForms` returns."],
      ["contextProviders", "`{ from }`", "A list of context providers."],
      ["schedules", "list, [see below](#schedules)", "When the agent acts by itself."],
      ["playbooks", "list, [see below](#playbooks)", "What it does when something happens."],
      ["terminals", "`true`, or `{ inReplies, prime, scope, templates, speaker }`", "Screens for people. The application says where links lead. `templates` and `speaker` are `{ from }`."],
      ["caches", "`true`", "Tables of its own. The application says where they are kept."],
      ["vault", "`true`, or `{ http, sign, waitMs, tools }`", "Secrets that the agent uses without seeing them. `tools` is `{ from }`."],
      ["layers", "list of names, or `{ layer, config }`", "Layers, from `*.layer.ts` files."],
      ["subscribers", "list of names", "Subscribers, from `*.subscriber.ts` files."],
      ["stages", "stages by name, [see below](#stages)", "The parts of the agent's life, in order."],
      ["builtins", "list of names, `{ allow }` or `{ block }`", "Which of Foundry's own tools it has. A list is the same as `allow`."],
      ["eventDelivery", "`{ whenIdle, deferTimeoutMs }`", "Whether an event wakes an idle agent (`wake`) or waits for its next turn (`defer`)."],
      ["maxTurns", "number", "The most model calls in one run."],
      ["maxRetries", "number", "How often a tool that throws is run again."],
      ["maxConsecutiveErrors", "number", "How many tool errors in a row end a run."],
      ["maxConcurrentRuns", "number", "The most runs of this definition at one time."],
      ["runTimeoutMs", "number", "The longest that a run can take."],
      ["answerWaitMs", "number", "How long a run waits for an answer from whoever gave it the work."],
      ["compactionLimit", "number", "How many tokens a conversation can have before it is summed up."],
      ["compactionInstructions", "text or `{ from }`", "What to keep when it is. It can have places."],
      ["enableToolResultSummary", "`true` or `false`", "Whether tools can leave a short version of a long result."],
      ["serverMode", "`true` or `false`", "Whether the agent runs without anybody at a screen."],
      ["accountSessions", "`{ from }`", "Opens the accounts that apps are installed with."],
      ["mcpAdapter", "`{ from }`", "Which MCP servers an agent has on."],
      ["store", "`{ from }`", "Where its conversations are kept, when that isn't the application's `conversationStore`."],
      ["filterTools", "`{ from }`", "Which tools it has in each model call."],
      ["hooks", "`{ from }`", "A list of hooks."],
      ["calls", "`{ from }`", "A list of what `defineCall` returns."],
      ["inboxes", "`{ from }`", "A function that returns inbox items."],
      ["workingEnvironment", "`{ from }`", "What `defineWorkingEnvironment` returns."],
      ["repl", "`{ from }`", "What `defineRepl` returns."],
      ["displayManager", "`{ from }`", "A display manager of your own."],
      ["toolCallIds", "`{ from }`", "Where the ids of tool calls come from."],
      ["eventFormatter", "`{ from }`", "How the agent reads events."],
      ["prepareEvent", "`{ from }`", "What an event says by the time that the agent reads it."],
      ["configure", "`{ from }`", "Changes the agent before it is built for a run."],
      ["build", "`{ from }`", "Builds the agent in place of Foundry."],
      ["spawn", "`{ from }`", "Runs messages that the agent sends itself."],
      ["run", "`{ from }`", "The run itself, such as a voice call."],
      ["handler", "`{ from }`", "A run without a model."],
    ],
  },
  {
    id: "places",
    title: "Places in texts",
    intro: "`{{context.company}}` is filled for each run, from the data of the agent that runs.",
    fields: [
      ["context", "`{{context.company}}`", "The agent's own `context`, as far down as you like: `{{context.owner.name}}`."],
      ["agent", "`{{agent.name}}`", "Its `id`, `name` or `description`."],
      ["conversation", "`{{conversation.context.topic}}`", "The `id`, `title` or `context` of the conversation."],
      ["installations", "`{{installations.helpdesk.config.queue}}`", "The `config` or `accountId` of something it has installed, by the name of its file."],
      ["workspaceId", "`{{workspaceId}}`", "The workspace it is in."],
      ["env", "`{{env.MODEL}}`", "A variable of the [environment](#environment). It works everywhere in the file, and is the same for every agent."],
    ],
    notes: [
      "All but `env` work in `systemPrompt`, `compactionInstructions`, the `instructions` of a skill, and all through `goals`, `schedules` and `playbooks`. Text from a `.md` or `.txt` file can have them too.",
      "Put a text in quotes when it begins with a place, or when it has one and stands within `{ }` or `[ ]`.",
      "`{{context.city ?? your city}}` says what to write when there is nothing. Without that, the run fails and names what is missing.",
      "A value that is one place and nothing else keeps its type, so a number stays a number.",
      "`\\{{` writes the braces themselves. `{{$event.id}}` is left alone, for the `caches` of a playbook.",
    ],
    example: `description: A support agent for one company
systemPrompt: |
  You are {{agent.name ?? the support desk}} of {{context.company}}.
model: { provider: anthropic, model: claude-sonnet-5-6 }`,
  },
  {
    id: "environment",
    title: "Environment",
    intro: "The variables that a factory takes, by name, as a container takes them from whoever runs it. After the name comes its default, or nothing when it has to be given one, or these fields.",
    fields: [
      ["default", "text, number, `true` or `false`", "What it is when the factory is given none. When the default is a number, `true` or `false`, what it is given must be one too."],
      ["description", "text", "What it is for. For whoever sets it."],
      ["optional", "`true` or `false`", "Whether the factory can do without it. Without this and without a default, the factory can't be used until it is given one."],
    ],
    notes: [
      "A factory gets what it is given, and nothing else. For one of the project that is `factories: { support: { env: { MODEL: \"…\" } } }` in `foundry.config.ts`, by the folder of the factory, or `\".\"` for the one at the root of the project. For one that is added while Foundry runs, it is the `env` that it's added with. To pass on a variable that Foundry has, write `HELPDESK_KEY: process.env.HELPDESK_KEY`. An empty value counts as not set.",
      "`{{env.MODEL}}` can stand anywhere in the file, and in the `.md` and `.txt` files it leads to. It is filled when the factory is read, and is a number where its default is one.",
      "The code of the factory finds the same values in `process.env`, and so do SDKs and the programs that it starts. It finds none of Foundry's, except for what any program needs, such as `PATH`, `HOME` and `HTTPS_PROXY`. A worker from another factory has what that factory was given as well.",
      "What isn't the factory's keeps its own environment, also in a run of this factory. `foundry.application.ts` and the registries of the project have the host's, and a registry that is a package has what it was given. A `model: { provider, model }` uses the host's key for that provider, unless the factory is given one of its own, such as `ANTHROPIC_API_KEY`. A model with a `baseURL` needs an `apiKey` too.",
      "The same holds where runs share a process, with `execution: { mode: \"single-process\" }`. A file of code that two factories use, or a factory and an agent in code, is loaded once there, with the environment of the first who needs it, so read `process.env` in functions and not at the top of such a file. A worker thread that the code starts finds Foundry's environment there, unless it is started with `{ env: process.env }`. An agent that `execution.ownProcess` names, such as `support/desk`, still gets a process for each run.",
      "This keeps environments apart, and is no sandbox: the code of a factory runs as the user that Foundry runs as, and can read what that user can.",
      "Keep keys out of prompts, which go to the model, and out of `config`, which is saved with every agent that is created. Leave them to code.",
    ],
    example: `env:
  HELPDESK_KEY:                      # has to be given; the code of its tools reads it
  MODEL: claude-sonnet-5-6           # what it is when nobody gives another one
  TURNS: 20                          # a number, so what is given has to be one
  REGION: { description: Where the desk works, optional: true }

agents:
  desk:
    description: A support agent
    model: { provider: anthropic, model: "{{env.MODEL}}" }
    maxTurns: "{{env.TURNS}}"
    systemPrompt: You are support in {{env.REGION ?? every country}}.`,
  },
  {
    id: "installations",
    title: "Installations",
    intro: "What a new agent starts with. After that, its installations are its own data: `client.install`, `client.uninstall` and `configureAgent` change them for one agent.",
    fields: [
      ["app", "name or path", "An app, a `*.app.ts` file. An entry has `app`, `tool` or `mcp`."],
      ["tool", "name or path", "A shared tool, a `*.tool.ts` file."],
      ["mcp", "name or path", "An MCP server, a `*.mcp.ts` file."],
      ["config", "what the definition's `config` asks for", "Checked when the file is read."],
      ["account", "the id of an account", "For an app or MCP server that signs in, when every new agent uses the same account. For accounts of their own, install it with the account after you create the agent."],
    ],
    notes: ["`createAgent(route, { installations: [] })` creates an agent with none of them."],
    example: `description: A support agent
systemPrompt: You are support.
model: { provider: anthropic, model: claude-sonnet-5-6 }
components: [gmail]
installations:
  - { app: helpdesk, config: { queue: billing } }`,
  },
  {
    id: "skills",
    title: "Skills",
    intro: "The fields of `defineSkill`, with the text in place of a handler.",
    fields: [
      ["name", "text", "Required."],
      ["instructions", "text or `{ from }`", "Required. What the agent reads when it uses the skill. It can have places."],
      ["description", "text", "When to use it."],
      ["exposeToAgent", "`true` or `false`", "Whether the agent can choose it. Otherwise a person calls it, with `/name`."],
    ],
    example: `description: A support agent
systemPrompt: You are support.
model: { provider: anthropic, model: claude-sonnet-5-6 }
skills:
  - name: refunds
    description: How to refund somebody
    exposeToAgent: true
    instructions: Refund at most what was paid, and say when it arrives.`,
  },
  {
    id: "subagents",
    title: "Subagents",
    intro: "The fields of `defineSubagent`. A subagent does one task and is gone.",
    fields: [
      ["name", "text", "Required."],
      ["description", "text", "Required. When to use it."],
      ["systemPrompt", "text or `{ from }`", "Required. It can have places."],
      ["model", "as for an agent", "The agent's own model when left out."],
      ["tools", "list of tools", "From `*.tool.ts` files."],
      ["durable", "`true` or `false`", "Whether it remembers the conversation from one task to the next."],
      ["maxTurns", "number", "The most model calls for one task."],
      ["compactionLimit", "number", "How many tokens it can have before its conversation is summed up."],
    ],
    notes: ["For any other option of `defineSubagent`, write it in code and add it with `{ from }`."],
    example: `description: A support agent
systemPrompt: You are support.
model: { provider: anthropic, model: claude-sonnet-5-6 }
subagents:
  - name: reader
    description: Reads one long ticket closely
    systemPrompt: Say what the person wants, in one sentence.
    tools: [find-ticket]`,
  },
  {
    id: "durable-subagents",
    title: "Durable subagents",
    intro: "Workers that belong to an agent. Foundry creates each one when it is first used.",
    fields: [
      ["agent", "an agent of this file, or `{ from }`", "Required. What kind of agent the worker is."],
      ["description", "text", "What to use it for. The description of `agent` when left out."],
      ["eventDelivery", "`{ whenIdle, deferTimeoutMs }`", "As for an agent."],
      ["inherit", "`{ context, tools, memory, apps }`", "What it gets of the agent that owns it. `apps` is a list of `{ app, tools, operations, transmissions }`: the worker gets of an app what the entry lists, and nothing else."],
      ["cleanup", "`{ from }`", "A function that deletes what your application keeps for the worker, before it is purged."],
    ],
    example: `agents:
  desk:
    description: A support agent
    systemPrompt: You are support.
    model: { provider: anthropic, model: claude-sonnet-5-6 }
    installations: [{ app: helpdesk }]
    durableSubagents:
      librarian:
        agent: librarian
        inherit: { apps: [{ app: helpdesk, tools: [read_queue] }] }
  librarian:
    description: Knows every past ticket
    systemPrompt: Look for tickets like this one.
    model: { provider: anthropic, model: claude-haiku-5-5 }`,
  },
  {
    id: "schedules",
    title: "Schedules",
    intro: "The options of `defineSchedule`. Say when with exactly one of `cron`, `every`, `after` and `at`.",
    fields: [
      ["name", "text", "Required."],
      ["message", "text", "Required. What the agent is told then."],
      ["cron", "a cron expression", "`30 8 * * 1-5` is half past eight on working days."],
      ["timezone", "a time zone", "For `cron`, such as `Africa/Nairobi`."],
      ["every", "a duration", "Such as `6h`."],
      ["after", "a duration", "Once, that long after the schedule begins."],
      ["at", "a date and time", "Once, such as `2027-01-15T09:00:00+03:00`."],
      ["misfire", "`fire-once`, `skip` or `catch-up`", "What to do about times that passed while Foundry was off. For `cron` and `every`."],
      ["payload", "any data", "Comes with the message."],
      ["description", "text", "For whoever reads it."],
      ["enabled", "`true` or `false`", "`false` keeps it without running it."],
    ],
    notes: ["An agent's schedules and playbooks begin when it is created. Until somebody talks with it, they work in a conversation of its own, called Agent events. What the agent's data doesn't have yet, or code works out, begins with its first run."],
    example: `description: A support agent
systemPrompt: You are support.
model: { provider: anthropic, model: claude-sonnet-5-6 }
schedules:
  - name: morning
    cron: 30 8 * * 1-5
    timezone: "{{context.timezone ?? UTC}}"
    message: Say which tickets matter today.`,
  },
  {
    id: "playbooks",
    title: "Playbooks",
    intro: "The options of `composePlaybook`, with names in place of imports. How something arrives is in the transmission, which belongs to an app.",
    fields: [
      ["name", "text", "Required."],
      ["transmission", "name, path or `{ from }`", "Required. A `*.transmission.ts` file. For a change in the agent's own caches, a module of yours that exports `cacheTransmission`."],
      ["match", "`{ event, routes, predicate }`", "Which arrivals count. `event` is an `*.event.ts` file, `routes` are ids of routes, and `predicate` is `{ definition, parameters }` with a `*.predicate.ts` file."],
      ["directives", "list of `{ action, instruction, parameters }`", "What to do. `action` is an `*.action.ts` file."],
      ["applications", "list of names", "The apps it needs."],
      ["outbound", "list of `{ route, application, event, account, applicationAccount, instruction }`", "Where the agent can answer. `route` and the accounts are ids."],
      ["caches", "list of `{ cache, write }`", "Writes to the agent's caches, without a model."],
      ["serialization", "data", "How the event is written out for the agent."],
      ["enabled", "`true` or `false`", "`false` keeps it without running it."],
    ],
    notes: [
      "An agent has a playbook while the app that owns its transmission is installed, and every app that the playbook names. Install the app later, and the playbook begins with the next run.",
      "Foundry doesn't uninstall an app that a playbook of the agent needs. Take both off in one call: `configureAgent(id, { installations, playbooks })`, with the ones that stay.",
    ],
    example: `description: A support agent
systemPrompt: You are support.
model: { provider: anthropic, model: claude-sonnet-5-6 }
installations: [{ app: helpdesk }]
playbooks:
  - name: new-tickets
    transmission: tickets
    match: { event: ticket-created }
    directives:
      - { action: respond, instruction: Draft an answer. }`,
  },
  {
    id: "goals",
    title: "Goals",
    intro: "The options of `defineGoals`. The program is there from the first run, and the agent can revise all of it that isn't `locked`.",
    fields: [
      ["program", "`{ key, goals }`", "Required. Each goal has a `key`, a `title`, an `objective` and `items`, which are `{ key, label }`. A goal and an item can be `locked: true`."],
      ["scope", "`conversation` or `instance`", "Whether each conversation has its own progress, or the agent has one for all of them. `conversation` when left out, and `instance` in a stage."],
      ["adapter", "`{ from }`", "Where progress is kept: a goal adapter, or a function that returns one. A SQLite file, `.foundry/data/goals.sqlite`, when left out."],
    ],
  },
  {
    id: "stages",
    title: "Stages",
    intro: "The parts of an agent's life, in the order in which they are written, such as getting to know somebody and then working for them. A new agent is in the first one. The name of the stage it is in is data on the agent: `context.stage`.",
    fields: [
      ["until", "text", "When the stage is over. The agent gets the tool `next_stage`, and calls it then. Without `until`, the agent stays until your application moves it."],
      ["systemPrompt", "as for an agent", "Comes below the agent's own."],
      ["tools", "as for an agent", "In addition to the agent's own."],
      ["skills", "as for an agent", "In addition to the agent's own."],
      ["subagents", "as for an agent", "In addition to the agent's own."],
      ["delegates", "as for an agent", "In addition to the agent's own."],
      ["memory", "as for an agent", "In addition to the agent's own."],
      ["schedules", "as for an agent", "In addition to the agent's own. They end with the stage."],
      ["playbooks", "as for an agent", "In addition to the agent's own. They end with the stage."],
      ["goals", "as for an agent", "In place of the agent's own. `next_stage` is refused until they are settled."],
      ["model", "as for an agent", "In place of the agent's own."],
      ["maxTurns", "as for an agent", "In place of the agent's own."],
      ["builtins", "as for an agent", "In place of the agent's own."],
    ],
    notes: [
      "`next_stage` leads to the stage that comes next in the file. The new schedules and playbooks begin at once, and the rest with the next message.",
      "Your application can put an agent in any stage: write `stage` into its `context` with `configureAgent`. Give it the whole context, because it takes the place of the old one.",
      "An agent whose `context.stage` isn't a stage of the file is in the first one.",
    ],
    example: `description: Gets to know somebody, then helps them
systemPrompt: You help {{context.person}}.
model: { provider: anthropic, model: claude-sonnet-5-6 }
stages:
  welcome:
    systemPrompt: Find out what they need, one question at a time.
    until: You know what they need.
    goals:
      program:
        goals:
          - key: needs
            title: Know what they need
            objective: Learn what they want help with, and when
            items:
              - { key: work, label: What they want help with }
              - { key: hours, label: When it suits them }
  everyday:
    schedules:
      - { name: check-in, every: 1d, message: Ask how it goes. }`,
  },
];
