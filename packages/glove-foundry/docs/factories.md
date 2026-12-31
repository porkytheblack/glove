# Factories

A factory is a `factory.yaml` that defines agents. It has the fields of `defineAgent`,
for one agent or for several that belong together, and takes the place of their
`agent.ts` files. From there on nothing differs: agents are created as data, and each run
is assembled from the definition, the agent's data and the message.

```text
my-project/
  foundry.application.ts                    optional: database, accounts, routes, who may call
  host/
    apps/github.app.ts                      optional: host:github, for every factory
  factory.yaml                              optional: agents of the project itself
  agents/
    support/
      factory.yaml                          support/desk and support/bug-writer
      tools/find-ticket.tool.ts
      tools/file-issue.tool.ts
      apps/helpdesk.app.ts                  its tools, its transmissions
      transmissions/tickets.transmission.ts
      events/ticket-created.event.ts
      actions/answer.action.ts
    research/
      agent.ts                              an agent in code, beside them
```

```yaml
# agents/support/factory.yaml
models:
  balanced: { provider: anthropic, model: claude-sonnet-5-6 }

defaults:
  model: balanced

agents:
  desk:
    description: A support agent for one company
    systemPrompt: You are support for {{context.company}}.
    tools: [find-ticket]                 # every desk has these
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
    systemPrompt: Check that nobody has reported it yet, then file it.
    tools: [find-ticket, file-issue]
```

```bash
npx glove-foundry check    # what is wrong, with the lines, or what the agents have
npx glove-foundry dev      # run the project, and again after each change
```

The project's `package.json` needs `"type": "module"`, because Foundry takes only ES modules.
It needs no `foundry.application.ts` to run. Without one, agents and conversations are kept
in files under `.foundry/data`, which suits one machine. With one, they are kept where its
`data` and `conversationStore` say, and only in memory when it has none.

[Build a factory](https://glove.dterminal.net/foundry/docs/factories/tutorial) makes one
step by step, from an empty folder. The rest of this document is the reference.

## The file

A factory is a file called `factory.yaml` or `factory.yml`, in a folder under `agents/` or at the root of the project. These are its keys.

| Field | Holds | Means |
| --- | --- | --- |
| `agents` | agents by name | Required. Each one becomes a definition. A name has lowercase letters, digits and hyphens, and begins with a letter. |
| `models` | models by name | What `model` can name: options of `createAdapter`, `{ from }`, or the name of another model. |
| `defaults` | fields of an agent | For every agent that doesn't have the field itself. All fields but `stages` and `durableSubagents`. |
| `env` | variables by name, [see below](#environment) | What the factory takes from whoever runs it. |
| `description` | text | What the agents of this file are for. For whoever reads it. |

- The route of an agent is the folder, then its name: `desk` in `agents/support/factory.yaml` is `support/desk`. An agent that is called what the folder is has the folder's own route: `support` in that file is `support`.
- The agents of the factory at the root of the project have no folder in front: `desk` in `factory.yaml` is `desk`.
- An `agent.ts` and a factory can't define the same route. They can stand next to each other in one project, and in one folder.

```yaml
models:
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
    systemPrompt: Say which queue a ticket belongs in.
```

## Names, paths and from

A factory points to code in one of four ways.

| Kind | Written as | Means |
| --- | --- | --- |
| `name` | `helpdesk` | A definition in the factory's folder, by the name of its file: `helpdesk` is `apps/helpdesk.app.ts`. Files are found as they are for an `agent.ts` in that folder. |
| `path` | `../shared/apps/helpdesk.app.ts` | A definition from another folder of the project, by its file. A path begins with `./` or `../` and is relative to the factory. |
| `registry` | `host:github`, `acme:github` | A definition in a [registry](#registries), by the registry's name and the name of its file: `host:github` is `host/apps/github.app.ts` of the project, and `acme:github` is `apps/github.app.js` of the package that is called `acme`. It can be an app, a tool, an MCP server, a transmission, an event, a predicate or an action. The factory can only be used where it is there. |
| `from` | `{ from: ./prompt.md }`, `{ from: ./tools.ts, export: botTools }` | Any other value. A `.md` or `.txt` file is a text. From a module it is the `export` that you name, or the default export. |

- A function that `from` leads to is used as the field's resolver: it gets `(agent, context)` for each run, as it does in `defineAgent`.
- Every list takes `{ from }` in place of the list or among its entries. An export that is a list adds all of its entries.
- `{ from: ../research/factory.yaml, export: reader }` is an agent of another factory, for `durableSubagents`.

## Agent

The fields of `defineAgent`, by their own names. `description` is required, and so are `model` and `systemPrompt` unless `run`, `handler` or `spawn` takes their place.

| Field | Holds | Means |
| --- | --- | --- |
| `description` | text | What the agent is for. |
| `tags` | list of texts | For the inspector and the API. |
| `model` | a name from `models`, options of `createAdapter`, or `{ from }` | `{ provider, model }` and any other option of `createAdapter`. The key comes from the provider's environment variable, such as `ANTHROPIC_API_KEY`. |
| `systemPrompt` | text or `{ from }` | What the agent is told. It can have [places](#places-in-texts). |
| `tools` | list of tools | Tools that every agent of this kind has, from `*.tool.ts` files. A tool that is made for each installation goes in `installations`. |
| `components` | list of names | The catalogue: tools, apps, MCP servers, memory, layers and subscribers that an agent can have. What the other fields name is in it already. |
| `installations` | list, [see below](#installations) | What a new agent has installed when it is created without `installations` of its own. |
| `skills` | list, [see below](#skills) | Instructions the agent loads when it needs them. |
| `subagents` | list, [see below](#subagents) | Helpers for one task at a time, within a run. |
| `delegates` | list of `{ agent, description }` | Agents to hand work to. `agent` is one of this file, or a route. |
| `durableSubagents` | workers by name, [see below](#durable-subagents) | Workers that the agent owns, with a memory of their own. |
| `mesh` | `true`, or `{ waitMs, peers, link, mount, include, filter }` | Messages between agents of one workspace. All but `waitMs` are `{ from }`. |
| `memory` | list of names, or `{ profile, config }` | Memory profiles, from `*.memory.ts` files. |
| `goals` | `{ program, scope, adapter }`, [see below](#goals) | What the agent is there to get done, and how far it is. |
| `facts` | `{ from }` | What `defineFacts` returns. |
| `forms` | `{ from }` | A list of what `defineForms` returns. |
| `contextProviders` | `{ from }` | A list of context providers. |
| `schedules` | list, [see below](#schedules) | When the agent acts by itself. |
| `playbooks` | list, [see below](#playbooks) | What it does when something happens. |
| `terminals` | `true`, or `{ inReplies, prime, scope, templates, speaker }` | Screens for people. The application says where links lead. `templates` and `speaker` are `{ from }`. |
| `caches` | `true` | Tables of its own. The application says where they are kept. |
| `vault` | `true`, or `{ http, sign, waitMs, tools }` | Secrets that the agent uses without seeing them. `tools` is `{ from }`. |
| `layers` | list of names, or `{ layer, config }` | Layers, from `*.layer.ts` files. |
| `subscribers` | list of names | Subscribers, from `*.subscriber.ts` files. |
| `stages` | stages by name, [see below](#stages) | The parts of the agent's life, in order. |
| `builtins` | list of names, `{ allow }` or `{ block }` | Which of Foundry's own tools it has. A list is the same as `allow`. |
| `eventDelivery` | `{ whenIdle, deferTimeoutMs }` | Whether an event wakes an idle agent (`wake`) or waits for its next turn (`defer`). |
| `maxTurns` | number | The most model calls in one run. |
| `maxRetries` | number | How often a tool that throws is run again. |
| `maxConsecutiveErrors` | number | How many tool errors in a row end a run. |
| `maxConcurrentRuns` | number | The most runs of this definition at one time. |
| `runTimeoutMs` | number | The longest that a run can take. |
| `answerWaitMs` | number | How long a run waits for an answer from whoever gave it the work. |
| `compactionLimit` | number | How many tokens a conversation can have before it is summed up. |
| `compactionInstructions` | text or `{ from }` | What to keep when it is. It can have places. |
| `enableToolResultSummary` | `true` or `false` | Whether tools can leave a short version of a long result. |
| `serverMode` | `true` or `false` | Whether the agent runs without anybody at a screen. |
| `accountSessions` | `{ from }` | Opens the accounts that apps are installed with. |
| `mcpAdapter` | `{ from }` | Which MCP servers an agent has on. |
| `store` | `{ from }` | Where its conversations are kept, when that isn't the application's `conversationStore`. |
| `filterTools` | `{ from }` | Which tools it has in each model call. |
| `hooks` | `{ from }` | A list of hooks. |
| `calls` | `{ from }` | A list of what `defineCall` returns. |
| `inboxes` | `{ from }` | A function that returns inbox items. |
| `workingEnvironment` | `{ from }` | What `defineWorkingEnvironment` returns. |
| `repl` | `{ from }` | What `defineRepl` returns. |
| `displayManager` | `{ from }` | A display manager of your own. |
| `toolCallIds` | `{ from }` | Where the ids of tool calls come from. |
| `eventFormatter` | `{ from }` | How the agent reads events. |
| `prepareEvent` | `{ from }` | What an event says by the time that the agent reads it. |
| `configure` | `{ from }` | Changes the agent before it is built for a run. |
| `build` | `{ from }` | Builds the agent in place of Foundry. |
| `spawn` | `{ from }` | Runs messages that the agent sends itself. |
| `run` | `{ from }` | The run itself, such as a voice call. |
| `handler` | `{ from }` | A run without a model. |

## Places in texts

`{{context.company}}` is filled for each run, from the data of the agent that runs.

| Kind | Written as | Means |
| --- | --- | --- |
| `context` | `{{context.company}}` | The agent's own `context`, as far down as you like: `{{context.owner.name}}`. |
| `agent` | `{{agent.name}}` | Its `id`, `name` or `description`. |
| `conversation` | `{{conversation.context.topic}}` | The `id`, `title` or `context` of the conversation. |
| `installations` | `{{installations.helpdesk.config.queue}}` | The `config` or `accountId` of something it has installed, by the name of its file. |
| `workspaceId` | `{{workspaceId}}` | The workspace it is in. |
| `env` | `{{env.MODEL}}` | A variable of the [environment](#environment). It works everywhere in the file, and is the same for every agent. |

- All but `env` work in `systemPrompt`, `compactionInstructions`, the `instructions` of a skill, and all through `goals`, `schedules` and `playbooks`. Text from a `.md` or `.txt` file can have them too.
- Put a text in quotes when it begins with a place, or when it has one and stands within `{ }` or `[ ]`.
- `{{context.city ?? your city}}` says what to write when there is nothing. Without that, the run fails and names what is missing.
- A value that is one place and nothing else keeps its type, so a number stays a number.
- `\{{` writes the braces themselves. `{{$event.id}}` is left alone, for the `caches` of a playbook.

```yaml
# one agent
description: A support agent for one company
systemPrompt: |
  You are {{agent.name ?? the support desk}} of {{context.company}}.
model: { provider: anthropic, model: claude-sonnet-5-6 }
```

## Environment

The variables that a factory takes, by name, as a container takes them from whoever runs it. After the name comes its default, or nothing when it has to be given one, or these fields.

| Field | Holds | Means |
| --- | --- | --- |
| `default` | text, number, `true` or `false` | What it is when the factory is given none. When the default is a number, `true` or `false`, what it is given must be one too. |
| `description` | text | What it is for. For whoever sets it. |
| `optional` | `true` or `false` | Whether the factory can do without it. Without this and without a default, the factory can't be used until it is given one. |

- A factory gets what it is given, and nothing else. For one of the project that is `factories: { support: { env: { MODEL: "…" } } }` in `foundry.config.ts`, by the folder of the factory, or `"."` for the one at the root of the project. For one that is added while Foundry runs, it is the `env` that it's added with. To pass on a variable that Foundry has, write `HELPDESK_KEY: process.env.HELPDESK_KEY`. An empty value counts as not set, and `check` says so.
- `npx glove-foundry check` warns of a variable that the factory's code reads by name, as in `process.env.HELPDESK_KEY`, and that isn't in `env`.
- `{{env.MODEL}}` can stand anywhere in the file, and in the `.md` and `.txt` files it leads to. It is filled when the factory is read, and is a number where its default is one.
- The code of the factory finds the same values in `process.env`, and so do SDKs and the programs that it starts. It finds none of Foundry's, except for what any program needs, such as `PATH`, `HOME` and `HTTPS_PROXY`. A worker from another factory has what that factory was given as well.
- What isn't the factory's keeps its own environment, also in a run of this factory. `foundry.application.ts` and the registries of the project have the host's, and a registry that is a package has what it was given. A `model: { provider, model }` uses the host's key for that provider, unless the factory is given one of its own, such as `ANTHROPIC_API_KEY`. A model with a `baseURL` needs an `apiKey` too.
- The same holds where runs share a process, with `execution: { mode: "single-process" }`. A file of code that two factories use, or a factory and an agent in code, is loaded once there, with the environment of the first who needs it, so read `process.env` in functions and not at the top of such a file. A worker thread that the code starts finds Foundry's environment there, unless it is started with `{ env: process.env }`. An agent that `execution.ownProcess` names, such as `support/desk`, still gets a process for each run.
- This keeps environments apart, and is no sandbox: the code of a factory runs as the user that Foundry runs as, and can read what that user can.
- Keep keys out of prompts, which go to the model, and out of `config`, which is saved with every agent that is created. Leave them to code.

```yaml
env:
  HELPDESK_KEY:                      # has to be given; the code of its tools reads it
  MODEL: claude-sonnet-5-6           # what it is when nobody gives another one
  TURNS: 20                          # a number, so what is given has to be one
  REGION: { description: Where the desk works, optional: true }

agents:
  desk:
    description: A support agent
    model: { provider: anthropic, model: "{{env.MODEL}}" }
    maxTurns: "{{env.TURNS}}"
    systemPrompt: You are support in {{env.REGION ?? every country}}.
```

## Installations

What a new agent starts with. After that, its installations are its own data: `client.install`, `client.uninstall` and `configureAgent` change them for one agent.

| Field | Holds | Means |
| --- | --- | --- |
| `app` | name or path | An app, a `*.app.ts` file. An entry has `app`, `tool` or `mcp`. |
| `tool` | name or path | A shared tool, a `*.tool.ts` file. |
| `mcp` | name or path | An MCP server, a `*.mcp.ts` file. |
| `config` | what the definition's `config` asks for | Checked when the file is read. |
| `account` | the id of an account | For an app or MCP server that signs in, when every new agent uses the same account. For accounts of their own, install it with the account after you create the agent. |

- `createAgent(route, { installations: [] })` creates an agent with none of them.

```yaml
# one agent
description: A support agent
systemPrompt: You are support.
model: { provider: anthropic, model: claude-sonnet-5-6 }
components: [gmail]
installations:
  - { app: helpdesk, config: { queue: billing } }
```

## Skills

The fields of `defineSkill`, with the text in place of a handler.

| Field | Holds | Means |
| --- | --- | --- |
| `name` | text | Required. |
| `instructions` | text or `{ from }` | Required. What the agent reads when it uses the skill. It can have places. |
| `description` | text | When to use it. |
| `exposeToAgent` | `true` or `false` | Whether the agent can choose it. Otherwise a person calls it, with `/name`. |

```yaml
# one agent
description: A support agent
systemPrompt: You are support.
model: { provider: anthropic, model: claude-sonnet-5-6 }
skills:
  - name: refunds
    description: How to refund somebody
    exposeToAgent: true
    instructions: Refund at most what was paid, and say when it arrives.
```

## Subagents

The fields of `defineSubagent`. A subagent does one task and is gone.

| Field | Holds | Means |
| --- | --- | --- |
| `name` | text | Required. |
| `description` | text | Required. When to use it. |
| `systemPrompt` | text or `{ from }` | Required. It can have places. |
| `model` | as for an agent | The agent's own model when left out. |
| `tools` | list of tools | From `*.tool.ts` files. |
| `durable` | `true` or `false` | Whether it remembers the conversation from one task to the next. |
| `maxTurns` | number | The most model calls for one task. |
| `compactionLimit` | number | How many tokens it can have before its conversation is summed up. |

- For any other option of `defineSubagent`, write it in code and add it with `{ from }`.

```yaml
# one agent
description: A support agent
systemPrompt: You are support.
model: { provider: anthropic, model: claude-sonnet-5-6 }
subagents:
  - name: reader
    description: Reads one long ticket closely
    systemPrompt: Say what the person wants, in one sentence.
    tools: [find-ticket]
```

## Durable subagents

Workers that belong to an agent. Foundry creates each one when it is first used.

| Field | Holds | Means |
| --- | --- | --- |
| `agent` | an agent of this file, or `{ from }` | Required. What kind of agent the worker is. |
| `description` | text | What to use it for. The description of `agent` when left out. |
| `eventDelivery` | `{ whenIdle, deferTimeoutMs }` | As for an agent. |
| `inherit` | `{ context, tools, memory, apps }` | What it gets of the agent that owns it. `apps` is a list of `{ app, tools, operations, transmissions }`: the worker gets of an app what the entry lists, and nothing else. |
| `cleanup` | `{ from }` | A function that deletes what your application keeps for the worker, before it is purged. |

```yaml
agents:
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
    model: { provider: anthropic, model: claude-haiku-5-5 }
```

## Schedules

The options of `defineSchedule`. Say when with exactly one of `cron`, `every`, `after` and `at`.

| Field | Holds | Means |
| --- | --- | --- |
| `name` | text | Required. |
| `message` | text | Required. What the agent is told then. |
| `cron` | a cron expression | `30 8 * * 1-5` is half past eight on working days. |
| `timezone` | a time zone | For `cron`, such as `Africa/Nairobi`. |
| `every` | a duration | Such as `6h`. |
| `after` | a duration | Once, that long after the schedule begins. |
| `at` | a date and time | Once, such as `2027-01-15T09:00:00+03:00`. |
| `misfire` | `fire-once`, `skip` or `catch-up` | What to do about times that passed while Foundry was off. For `cron` and `every`. |
| `payload` | any data | Comes with the message. |
| `description` | text | For whoever reads it. |
| `enabled` | `true` or `false` | `false` keeps it without running it. |

- An agent's schedules and playbooks begin when it is created. Until somebody talks with it, they work in a conversation of its own, called Agent events. What the agent's data doesn't have yet, or code works out, begins with its first run.

```yaml
# one agent
description: A support agent
systemPrompt: You are support.
model: { provider: anthropic, model: claude-sonnet-5-6 }
schedules:
  - name: morning
    cron: 30 8 * * 1-5
    timezone: "{{context.timezone ?? UTC}}"
    message: Say which tickets matter today.
```

## Playbooks

The options of `composePlaybook`, with names in place of imports. How something arrives is in the transmission, which belongs to an app.

| Field | Holds | Means |
| --- | --- | --- |
| `name` | text | Required. |
| `transmission` | name, path or `{ from }` | Required. A `*.transmission.ts` file. For a change in the agent's own caches, a module of yours that exports `cacheTransmission`. |
| `match` | `{ event, routes, predicate }` | Which arrivals count. `event` is an `*.event.ts` file, `routes` are ids of routes, and `predicate` is `{ definition, parameters }` with a `*.predicate.ts` file. |
| `directives` | list of `{ action, instruction, parameters }` | What to do. `action` is an `*.action.ts` file. |
| `applications` | list of names | The apps it needs. |
| `outbound` | list of `{ route, application, event, account, applicationAccount, instruction }` | Where the agent can answer. `route` and the accounts are ids. |
| `caches` | list of `{ cache, write }` | Writes to the agent's caches, without a model. |
| `serialization` | data | How the event is written out for the agent. |
| `enabled` | `true` or `false` | `false` keeps it without running it. |

- An agent has a playbook while the app that owns its transmission is installed, and every app that the playbook names. Install the app later, and the playbook begins with the next run.
- Foundry doesn't uninstall an app that a playbook of the agent needs. Take both off in one call: `configureAgent(id, { installations, playbooks })`, with the ones that stay.

```yaml
# one agent
description: A support agent
systemPrompt: You are support.
model: { provider: anthropic, model: claude-sonnet-5-6 }
installations: [{ app: helpdesk }]
playbooks:
  - name: new-tickets
    transmission: tickets
    match: { event: ticket-created }
    directives:
      - { action: respond, instruction: Draft an answer. }
```

## Goals

The options of `defineGoals`. The program is there from the first run, and the agent can revise all of it that isn't `locked`.

| Field | Holds | Means |
| --- | --- | --- |
| `program` | `{ key, goals }` | Required. Each goal has a `key`, a `title`, an `objective` and `items`, which are `{ key, label }`. A goal and an item can be `locked: true`. |
| `scope` | `conversation` or `instance` | Whether each conversation has its own progress, or the agent has one for all of them. `conversation` when left out, and `instance` in a stage. |
| `adapter` | `{ from }` | Where progress is kept: a goal adapter, or a function that returns one. A SQLite file, `.foundry/data/goals.sqlite`, when left out. |

## Stages

The parts of an agent's life, in the order in which they are written, such as getting to know somebody and then working for them. A new agent is in the first one. The name of the stage it is in is data on the agent: `context.stage`.

| Field | Holds | Means |
| --- | --- | --- |
| `until` | text | When the stage is over. The agent gets the tool `next_stage`, and calls it then. Without `until`, the agent stays until your application moves it. |
| `systemPrompt` | as for an agent | Comes below the agent's own. |
| `tools` | as for an agent | In addition to the agent's own. |
| `skills` | as for an agent | In addition to the agent's own. |
| `subagents` | as for an agent | In addition to the agent's own. |
| `delegates` | as for an agent | In addition to the agent's own. |
| `memory` | as for an agent | In addition to the agent's own. |
| `schedules` | as for an agent | In addition to the agent's own. They end with the stage. |
| `playbooks` | as for an agent | In addition to the agent's own. They end with the stage. |
| `goals` | as for an agent | In place of the agent's own. `next_stage` is refused until they are settled. |
| `model` | as for an agent | In place of the agent's own. |
| `maxTurns` | as for an agent | In place of the agent's own. |
| `builtins` | as for an agent | In place of the agent's own. |

- `next_stage` leads to the stage that comes next in the file. The new schedules and playbooks begin at once, and the rest with the next message.
- Your application can put an agent in any stage: write `stage` into its `context` with `configureAgent`. Give it the whole context, because it takes the place of the old one.
- An agent whose `context.stage` isn't a stage of the file is in the first one.

```yaml
# one agent
description: Gets to know somebody, then helps them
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
      - { name: check-in, every: 1d, message: Ask how it goes. }
```

## Registries

A registry has tools, apps, MCP servers, transmissions, events, predicates and actions that
belong to no agent. A factory makes its agents of any of them, by name. The project has one
of its own, `host`, which is the `host` folder. Others are packages that you install, and
`foundry.config.ts` says what each is called:

```ts
// foundry.config.ts
import { defineConfig } from "glove-foundry/config";

export default defineConfig({
  registries: {
    host: "./registry",
    acme: { from: "@acme/registry", env: { GITHUB_KEY: process.env.GITHUB_KEY } },
  },
});
```

```text
my-project/
  foundry.config.ts
  factory.yaml                              desk and reviewer
  prompts/desk.md
  registry/
    tools/search-web.tool.ts                host:search-web
    transmissions/pull-requests.transmission.ts    host:pull-requests
  node_modules/@acme/registry/
    apps/github.app.js                      acme:github
```

```yaml
# factory.yaml
agents:
  desk:
    description: Answers questions
    model: { provider: anthropic, model: claude-sonnet-5-6 }
    systemPrompt: { from: ./prompts/desk.md }
    tools: [host:search-web]
    delegates: [{ agent: reviewer }]
  reviewer:
    description: Reviews pull requests
    model: { provider: anthropic, model: claude-sonnet-5-6 }
    systemPrompt: Review what is new in {{installations.github.config.repo}}.
    tools: [host:search-web]
    installations: [{ app: acme:github, config: { repo: acme/shop } }]
```

- A factory at the root of the project makes agents that are called by their names alone, such as `desk`. The project needs no `agents` folder then, and can have both. Of the root's own files, those in `tools`, `apps`, `transmissions` and so on are definitions of this factory, without a prefix. `foundry.config.ts` calls it `"."`: `factories: { ".": { env: { … } } }`.
- `tools/look-up.tool.ts` at the root belongs to the factory there, and finds what that factory is given. `host/tools/look-up.tool.ts` belongs to the project, works for every factory as `host:look-up`, and finds what Foundry has. Put what needs a key of the project's in `host`.
- A path, such as `./registry`, is a folder of the project. Its code has the environment of Foundry, unless you give it an `env`.
- Anything else is the name of a package that is installed. Its code gets what `env` gives it and nothing else, apart from what any program needs, such as `PATH`. As with a factory, this keeps environments apart and is no sandbox.
- A factory never gets the code or the keys of a registry.
- When a registry doesn't have what a factory names, or isn't there, that factory can't be used. What is wrong says which one, and what there is.
- Which account an app uses is up to the agent. A factory that lists `acme:github` works for everybody, and each agent gets its account as data, with `installations: [{ kind: "application", id: "github", accountId, config }]` when you create it, or later with `client.install`. The factory can't name one.
- `accountSessions` and `mcpAdapter` of `defineApplication` sign in for all registries. An agent's own come from its definition, as before.
- Two registries can have an app or a tool with the same name, and one agent can have one of the two. Transmissions are told apart by name in all of a project, so two different ones can't have the same name.
- `npx glove-foundry check` and `GET /api/factories` list the registries and what each has.

### Make a package that is a registry

It has the same files in the same folders, compiled to JavaScript: `tools/translate.tool.js`,
`apps/github.app.js`. When they aren't at its top, `package.json` says where they are:

```json
{
  "name": "@acme/registry",
  "version": "1.0.0",
  "type": "module",
  "files": ["dist"],
  "foundry": { "registry": "./dist" },
  "peerDependencies": { "glove-foundry": ">=0.19.0" }
}
```

`glove-foundry` belongs in `peerDependencies`, so that the package works with the one that
runs it. Say in its README which variables it reads, for whoever gives it an `env`.

## Add a factory while Foundry runs

Foundry takes factories while it runs when the application says where to keep them:

```ts
// foundry.application.ts
import { defineApplication, FileFoundryDataAdapter, fileConversations } from "glove-foundry";

export default defineApplication({
  name: "support",
  data: new FileFoundryDataAdapter({ file: ".foundry/data/foundry.json" }),
  conversationStore: fileConversations({ directory: ".foundry/data/conversations" }),
  factories: { folder: ".foundry/factories" },
});
```

```bash
npx glove-foundry add ./reviewer --check --env TEAM=web    # what is wrong with it, and add nothing
npx glove-foundry add ./reviewer --env TEAM=web --env HELPDESK_KEY
npx glove-foundry list                                     # the factories that are there, and their agents
npx glove-foundry remove reviewer
```

In a project's folder, these find Foundry by the `server` of its `foundry.config.ts`, and
read `.env` and `.env.local`. `--env HELPDESK_KEY` without a value passes on what it has here.
For a Foundry that runs elsewhere, use `--url` and `--token`, or `FOUNDRY_URL` and
`FOUNDRY_TOKEN`.

```ts
import { createFoundryClient } from "glove-foundry/client";

const foundry = createFoundryClient({ baseUrl: "http://127.0.0.1:4141" });
await foundry.addFactory({
  name: "reviewer",
  files: { "factory.yaml": yaml },
  env: { TEAM: "web" },
});
const agent = await foundry.agent("reviewer").create({ context: { company: "Acme" } });
```

- It is read and checked in full first. When something is wrong, `addFactory` throws a `FactoryError` with all of it, and nothing changes. `checkFactory` takes the same and only checks.
- Adding one with the name of an earlier one replaces that. Its files are all there is, so a file that is left out is gone. Of `env`, it keeps what you leave out, and an empty value takes one away. Runs that have begun finish with the version that they began with, and the next ones use the new one.
- `removeFactory` deletes its files and what it was given. The agents that it made stay in the data and rest. They go on when a factory with that name is added again.
- They are there again after a restart. The folder has the values of their variables in plain text, for the user that Foundry runs as, so it needs to last and to be private.
- A factory that is added brings `.yaml`, `.yml`, `.md` and `.txt` files, and everything that it does goes through registries. With `factories: { folder, code: true }` it may bring code as well. Whoever may add one can then run any code as the user that Foundry runs as.
- Without `requestAuthorization`, factories are added and removed only from this computer. With it, your adapter decides: the requests are `PUT` and `DELETE /api/factories/:name`, and `PUT /api/factories/:name?check=true` only checks.
- The factories of the project aren't replaced or removed this way. Change their files.

## Checking

`npx glove-foundry check [directory]` reads every factory of a project. It lists each agent
with its route, tools, installations, schedules and playbooks, the names of the variables
that each factory takes, and what it uses of registries. When something is wrong, it says so with
the lines, and exits with 1. First comes how the file is written, and then, once that is
right, what it points to:

```text
agents/support/factory.yaml can't be used:
  line 9, agents.desk.tools[0]: There is no tool "find-tickets" in this folder. There are "file-issue", "find-ticket".
```

A variable without a default has to be given for a check too, also where it runs in CI.

When Foundry starts, a factory that can't be used stops nothing else, as long as there is
another agent. Foundry says why on its error output, the agents of that factory rest, and a
message to one of them says the same. With a [`runQueue`](execution.md) that lasts, messages
that already waited for them wait on, and go on when the factory can be used again. When no
agent is left, Foundry doesn't start and says why. `check` is what finds it before.

Agents also rest when nothing makes them any more, because their agent in the file has
another name now, or the factory's folder is gone. Foundry lists them when it starts. They
stay in the data, and go on when there is an agent with that name again. An agent can't move
to another name, so give the old name back, or create new agents for the new one.

In code, `loadFactory` from `glove-foundry/factories` does the same. `agents()` gives the
definitions by name, and throws a `FactoryError` whose `problems` have a `path`, a `line` and
a `message`. `variables` are the names that the factory takes, and `uses()` what it uses of registries.
`loadFactory(path, { env, registries })` says what the factory is given, and where registries
other than `./host` are:

```ts
import { loadFactory, FactoryError } from "glove-foundry/factories";

const factory = await loadFactory("agents/support/factory.yaml");
const desk = (await factory.agents()).get("desk");
```

## Upgrade from 0.18

The code of a factory finds only the factory's own variables in `process.env`. Before, it
found all that Foundry has. List what the code reads in `env`, and pass it on:

```yaml
# agents/support/factory.yaml
env:
  HELPDESK_KEY:
```

```ts
// foundry.config.ts
export default defineConfig({
  factories: { support: { env: { HELPDESK_KEY: process.env.HELPDESK_KEY } } },
});
```

`npx glove-foundry check` names those that are missing. It reads the code as text, so it
can't see a variable that an SDK reads by itself, or one whose name is put together. Agents
in code, `foundry.application.ts` and models that are named by provider find Foundry's
environment as before.
