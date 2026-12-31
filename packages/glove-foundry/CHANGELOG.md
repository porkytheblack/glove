# glove-foundry

## 0.19.0

### Minor Changes

- [#261](https://github.com/porkytheblack/glove/pull/261) [`0c9effe`](https://github.com/porkytheblack/glove/commit/0c9effef4fc378eb808f208dc2e6d7849fe98c92) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Foundry runs factories as Docker runs images: a factory lists the variables that it takes, is made of what is in registries, and can be added while Foundry runs.

  - **Variables.** A `factory.yaml` lists them in `env`, with a default or without one, and `{{env.MODEL}}` works anywhere in the file. A factory gets what `factories: { support: { env: { … } } }` in `foundry.config.ts` gives it, and its code finds the same values in `process.env`.
  - **Breaking:** the code of a factory no longer finds Foundry's other variables in `process.env`. List what it reads in its `env`, and pass it on with `KEY: process.env.KEY`. `glove foundry check` names those that are missing. Agents in code, `foundry.application.ts` and models that are named by provider have Foundry's environment as before. This also holds in single-process mode. It keeps environments apart and is no sandbox: the code of a factory still runs as the user that Foundry runs as.
  - **Registries.** Tools, apps, MCP servers, transmissions, events, predicates and actions that belong to no agent can be used by every factory, by name. Those in the project's `host` folder are `host:github`. `registries` in `foundry.config.ts` names other folders, and packages that are installed: `{ acme: { from: "@acme/registry", env: { … } } }` makes `acme:github` work. A package finds the variables in its `env` and no others. The factory has neither their code nor their keys. Accounts stay on each agent's installation. `defineApplication` takes `accountSessions` and `mcpAdapter` for them.
  - **A factory at the root of the project.** A `factory.yaml` there makes agents that are called by their names alone, and the project needs no `agents` folder. Looking for agents, factories and definitions skips `node_modules` and folders whose names begin with a dot.
  - **Adding them while Foundry runs.** With `factories: { folder }` in `defineApplication`, `glove foundry add`, `list` and `remove`, `client.addFactory`, `checkFactory` and `removeFactory`, and `/api/factories` add, replace and remove factories. One is checked in full before anything changes, and `--check` does only that. They bring YAML and texts, and code only with `code: true`.
  - **A factory that can't be used stops nothing else.** Its agents rest and say why, and the rest of the project starts. Messages that a `runQueue` kept for them, and sleeps that ended meanwhile, go on when the factory can be used again. `glove foundry check` still fails.
  - **Schedules and playbooks begin when an agent is created** with `createAgent`, for those that are plain values or come from a factory. Before, a new agent did nothing until somebody wrote to it. Those that a resolver returns still begin with the first run, and so do those of agents that a data adapter writes by itself.
  - **Agents whose definition is gone rest.** When an agent definition is renamed or deleted, in YAML or in code, Foundry starts, lists the agents and subscriptions of the old name, and leaves them alone until there is one with that name again. Before, it didn't start.
  - `glove foundry dev` and `start` say when an application has no `data`, because its agents are gone when Foundry stops, and when a project has to have `"type": "module"`. `dev` also starts again after an install.
  - What is wrong with a factory is said in words, with what was probably meant.
  - A schedule that a definition dropped begins again when the definition has it again.
  - A place without quotes, such as `maxTurns: {{env.TURNS}}`, now says that it needs them.

- [#269](https://github.com/porkytheblack/glove/pull/269) [`edc7352`](https://github.com/porkytheblack/glove/commit/edc73521669a6cb87968553e21e78ccd2021284e) Thanks [@porkytheblack](https://github.com/porkytheblack)! - `voiceCall` now works with GPT-Live. After the first barge-in the caller heard nothing more, news waited for a pause that was never reported, and the transcript had none of the person's words. `RealtimeAgent` has a new `host` option that does what a provider leaves to whoever hosts it, and nothing the provider does itself:

  - it says when the agent is heard, from a playback clock;
  - it lets the agent speak again after an interruption, once the reply that was cut off is over;
  - it makes whole utterances of a continuous transcript, so `user_said` and `agent_said` come;
  - it sends silence while no audio comes, so GPT-Live and Gemini Live don't take a muted caller for a dead line.

  It is on in `voiceCall` and off in `RealtimeAgent`. If you wrapped an adapter to do any of this, or your room calls `notifyPlaybackState()` and `resumeOutput()` itself, pass `realtime: { host: false }` to `voiceCall`: both at once tell everything twice.

  Sound that an interrupted adapter drops now arrives as `audio_muted`.

- [#269](https://github.com/porkytheblack/glove/pull/269) [`f968343`](https://github.com/porkytheblack/glove/commit/f968343064f708c94f73166e19adaff971800512) Thanks [@porkytheblack](https://github.com/porkytheblack)! - GPT-Live can leave the thinking to the agent's own model. It only talks, and until now a model at OpenAI thought for it. With `delegation: "client"` and a `textModel`, each request it hands over runs a turn of the agent's own loop, with its tools, guards, approvals, memory and store, and GPT-Live tells the caller the reply:

  ```ts
  s2sDrivenModel({
    provider: "openai-live",
    delegation: "client",
    textModel: createAdapter({ provider: "anthropic" }),
  });
  ```

  It works in `RealtimeAgent` and in `voiceCall`. What both sides say is saved to the agent's store, where its model reads the request; what is said while a turn runs is saved after it. Requests that come in meanwhile share the next turn. A turn that is running at hang-up is finished: `RealtimeAgent` has `settled()` to wait for it and `cancelDelegations()` to give up on it, and `voiceCall` does the first when a call ends and the second when the run is cancelled.

  GPT-Live is told what the agent can do: its tools by the first line of their descriptions, and its subagents, Foundry delegates and skills by name. With goals, forms, facts or memory mounted it is also told to hand over each answer, since they only learn what is handed over.

  `textModel` works with every provider, and also serves the agent's text turns. The default is unchanged: `delegation: "responses"`.

  Long updates to GPT-Live are now cut between words.

### Patch Changes

- Updated dependencies [[`edc7352`](https://github.com/porkytheblack/glove/commit/edc73521669a6cb87968553e21e78ccd2021284e), [`edc7352`](https://github.com/porkytheblack/glove/commit/edc73521669a6cb87968553e21e78ccd2021284e), [`edc7352`](https://github.com/porkytheblack/glove/commit/edc73521669a6cb87968553e21e78ccd2021284e), [`f968343`](https://github.com/porkytheblack/glove/commit/f968343064f708c94f73166e19adaff971800512)]:
  - glove-voice-s2s@0.9.0

## 0.18.0

### Minor Changes

- [#265](https://github.com/porkytheblack/glove/pull/265) [`4c2890b`](https://github.com/porkytheblack/glove/commit/4c2890b09f9d10862e38072146d9639bc617d1ec) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Less work around each run, in every mode:

  - `waitForRun` hears that a run is over instead of asking ten times a second. It also resolves only once what the run asked for, such as a delegated task, has been taken in.
  - A run that waits for room starts when another one ends, not at the next poll, and the queue no longer goes through finished runs to find what is due.
  - Schedules of different conversations that are due at the same time start side by side, not one after another. Those of one conversation keep their order.
  - The daemon no longer sends a run's whole input along with every line of output, which is every piece of a reply that streams.
  - `FileFoundryDataAdapter` parses its file again only when it changed, and commits writes that wait at the same time together.
  - `listEvents` of a data adapter gets an optional filter (`ids`, `agentId`, `conversationId`, `status`), so that Foundry needn't read the whole event journal for each run. Adapters that ignore it keep working.
  - `glove foundry start` no longer keeps a second process around only to watch the first.

  Fixed: cancelling a run could start another one, when somebody had pressed a button of a terminal while that run was still busy with an earlier one. What was pressed now waits for the conversation's next run, like everything else a cancelled run was given, and a message sent after the cancel no longer overtakes it.

  Fixed: an event that a run had handled could be delivered again after a restart, when the run ended at the very moment its unread mail was taken back.

- [#264](https://github.com/porkytheblack/glove/pull/264) [`7b7b977`](https://github.com/porkytheblack/glove/commit/7b7b977cfb6021871196f9233133b8cb2b9c3a65) Thanks [@porkytheblack](https://github.com/porkytheblack)! - An application can say where its runs are kept. `runQueue` on `defineApplication` is a function that opens a queue adapter of Station's, such as `() => new SqliteAdapter({ dbPath: ".data/runs.sqlite" })` from `station-adapter-sqlite`. Runs stay in memory when it is left out.

  With a queue that lasts, runs that waited go on after a restart under their own ids, in order and one at a time per conversation. A run that was at work has failed, with the reason in its `error`, or is tried again when `execution.maxAttempts` is more than 1. Events and schedule occurrences still come from the data adapter's journal, and the runs that waited for them are cancelled, so nothing is done twice. A run that finished just as Foundry stopped counts as finished: its result still reaches whoever handed it the work, and an occurrence isn't delivered again.

  `runtime.listRuns` and `GET /api/runs` return every run that waits or is at work and the newest 1,000 that ended. Ended runs are deleted after 30 days.

  Purging a durable worker also removes its runs, with the messages and results in them.

- [#265](https://github.com/porkytheblack/glove/pull/265) [`4c2890b`](https://github.com/porkytheblack/glove/commit/4c2890b09f9d10862e38072146d9639bc617d1ec) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Foundry can run everything in one process: `execution: { mode: "single-process" }` in `foundry.config.ts`. Runs share a few threads instead of getting a process each, so they start in milliseconds and hundreds of them fit in the memory of a few. Threads start as they are needed, up to `execution.threads` (one less than the machine's cores by default), and the API keeps its own. `threads: 0` puts runs on Foundry's own thread. Agents listed in `execution.ownProcess` still get a process for each run. An uncaught error or `process.exit()` in a run ends only that run, its output stays its own, and a run that never lets go of its thread is ended with that thread. A process for each run stays the default. See `docs/execution.md`.

### Patch Changes

- [#264](https://github.com/porkytheblack/glove/pull/264) [`7b7b977`](https://github.com/porkytheblack/glove/commit/7b7b977cfb6021871196f9233133b8cb2b9c3a65) Thanks [@porkytheblack](https://github.com/porkytheblack)! - A `glove_foundry_background` task with `reconvene` reports to the shared inbox when it ends, however long it takes. Foundry used to wait for 60 seconds and then post the unfinished run, and the result never followed. With a `runQueue` that lasts, a task is also reported when Foundry restarts before it ends.

- [#264](https://github.com/porkytheblack/glove/pull/264) [`fc237ea`](https://github.com/porkytheblack/glove/commit/fc237ea06ba14e22306599ca9195cbd51ca45ce6) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Foundry starts again after a crash in the middle of a write to `FileFoundryDataAdapter`'s file. A lock that a dead process left is given up after `staleLockMs` (30 seconds), but a write waited only 10 seconds for it, so a restart in between failed. `lockTimeoutMs` is now 10 seconds longer than `staleLockMs` unless you set it.

- [#265](https://github.com/porkytheblack/glove/pull/265) [`2586b58`](https://github.com/porkytheblack/glove/commit/2586b58bcb0ddeb1f4361a2b0965ef5c21eef706) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Starting a run no longer reads every conversation of every agent. Foundry reads the open delegations once and keeps track of them, so a run starts as fast with a thousand agents as with ten, and many schedules due at the same time start sooner.

- [#264](https://github.com/porkytheblack/glove/pull/264) [`7b7b977`](https://github.com/porkytheblack/glove/commit/7b7b977cfb6021871196f9233133b8cb2b9c3a65) Thanks [@porkytheblack](https://github.com/porkytheblack)! - A run survives the computer going to sleep. Foundry's runner took a pause of more than about 15 seconds for a lease that had run out, and on waking it stopped every run in progress with "Station lease expired and all attempts were exhausted". Runs now go on where they were, and the time the process was held up doesn't count towards `runTimeoutMs`.

## 0.17.1

### Patch Changes

- Updated dependencies [[`c3bc244`](https://github.com/porkytheblack/glove/commit/c3bc2441d9a19327193577585470969640518290)]:
  - glove-core@4.14.0
  - glove-caches@0.1.1
  - glove-facts@0.2.5
  - glove-js@0.6.5
  - glove-lisp@0.6.5
  - glove-mcp@2.0.1
  - glove-memory@2.5.1
  - glove-mesh@0.3.5
  - glove-python@0.5.5
  - glove-terminals@0.1.1
  - glove-vault@0.1.1
  - glove-voice-s2s@0.8.1
  - glove-working-environment@0.8.1

## 0.17.0

### Minor Changes

- [#258](https://github.com/porkytheblack/glove/pull/258) [`59b7726`](https://github.com/porkytheblack/glove/commit/59b772611d4880b04addbf17825830c305dca176) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Factories: agents written in YAML. A `factory.yaml` in the agents folder defines one or more agents with the fields of `defineAgent`, and names the tools, apps, playbook parts and memory of the project by their files. Foundry assembles the definitions when it starts, and they run like any other.

  - `stages` take an agent through a lifecycle, such as getting to know somebody before everyday work. A stage adds to what the agent always has, and can have goals to settle before the next one.
  - `{{context.company}}` in a text is filled from the agent, its conversation or its installations.
  - `glove foundry check` reads every factory and lists what is wrong, with line numbers. `loadFactory` from `glove-foundry/factories` does the same in code.
  - `defineAgent` takes `installations`: what a new instance has installed when it is created without any of its own.
  - `fileConversations` keeps transcripts in files, as the `conversationStore` of an application.
  - A project without a `foundry.application.ts` keeps its agents, conversations and transcripts under `.foundry/data`. Before, they were gone when the process stopped.

- [#256](https://github.com/porkytheblack/glove/pull/256) [`e5148d9`](https://github.com/porkytheblack/glove/commit/e5148d9756fb2ca54abf00d0d193599f6165bb65) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Foundry hosts caches, the tables of `glove-caches`. Give `defineApplication` `caches: new FileCacheStore({ directory })` and an agent `caches: true`. Open terminals follow the records they show. A playbook can write to a cache by itself with `caches: [{ cache, write }]`, and doesn't start the agent when it has no `directives`. What changes in a cache can match a playbook too, through Foundry's own transmission `cache` with `cacheChangedEvent` and `cacheChangePredicate`. `runtime.caches`, `client.caches` and `/api/caches` read and write the records. A transmission of your own can no longer be called `cache`.

  Every run, cache write and message between agents now carries the chain of what led to it. A playbook runs at most once in a chain, so nothing sets itself off again. What somebody else than the agent's own person said on a terminal stays marked as theirs when work is handed on, and that work doesn't use what the person allowed for good.

- [#256](https://github.com/porkytheblack/glove/pull/256) [`9f14233`](https://github.com/porkytheblack/glove/commit/9f142335818d16ea5e43a70e71cf8a0e7bb0e583) Thanks [@porkytheblack](https://github.com/porkytheblack)! - An application can say who wrote to an agent, in the same ids as `owner`. `sender` on `defineApplication` does it for what comes in by a route: `sender: async ({ event }) => (await users.byPhone(event.from))?.id`. `send(agentId, conversationId, message, { sender })` does it for a message in your own app, and so do `steer`, `POST /v1/runs` and the endpoints that speak OpenAI's API.

  When it is the person the agent works for, it is their word wherever they wrote it. It reaches the agent as theirs and not as an event from outside, it can answer their terminals, and what they allowed for good covers it. A message from anybody else permits nothing in their name. Nothing changes for an application that says nothing: messages in its own chat are the owner's, and what comes in by a route is from outside.

- [#256](https://github.com/porkytheblack/glove/pull/256) [`e5148d9`](https://github.com/porkytheblack/glove/commit/e5148d9756fb2ca54abf00d0d193599f6165bb65) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Foundry hosts terminals, the screens of `glove-terminals`. Give `defineApplication` `terminals: { url: (terminal) => … }` and turn them on in an agent with `terminals: true`. The agent can then answer with something to tap, in its reply or with a tool. An answer reaches the conversation it belongs to once, whichever process took it and however much later it comes, and a button can call one of the agent's tools with the tap as its permission. `createTerminalHandler` from `glove-foundry/terminals` serves the links in your own application, which knows who is signed in. `runtime.terminals`, `client.terminals` and `/api/terminals` list, read, answer, follow and close them. During a voice call a terminal can go to the screen next to it (`onTerminalOpened`, and `terminal` messages in a WebSocket room). A run's output has the link where a terminal stands, on a line of its own, and a reply that is streamed over the OpenAI-compatible endpoints is followed by it. The inspector says when a terminal was opened, changed or refused, and why. Terminals need a data adapter that keeps them: `FileFoundryDataAdapter` does, and one of your own needs `claimTerminal`, `getTerminal`, `listTerminals` and `replaceTerminal`. `terminalHasWork` tells it which ones to give for `listTerminals({ work: true })`.

  New on `defineApplication` for this are `owner`, which says whom an agent works for (its workspace when left out), and `shownAs`, the name people read for an agent.

- [#257](https://github.com/porkytheblack/glove/pull/257) [`2b2ee6b`](https://github.com/porkytheblack/glove/commit/2b2ee6b97c13371a3dcc3a7730fb34748602d884) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Foundry keeps a vault for everybody its agents work for, with `glove-vault`. Give `defineApplication` `vault: { store: new FileVaultStore(folder), executor: { folder } }` and an agent `vault: true`. The agent sees what the person saved by name only, asks them for what is missing, and uses a secret in a web request or in a tool of yours (`vault: { tools }`). No run ever holds the value. When the person takes long, the agent goes on with other work, and its conversation is told what became of it, after a restart too.

  `runtime.vault(owner)` is that person's side: what they saved, what they are asked, and their answers. `client.vault(owner)` has the same over HTTP, for an application that has `requestAuthorization`. Without it Foundry serves no vault, because any program on the machine could say yes in the person's name.

  What a person allows for good covers the work they started, and their own schedules. They are asked again as soon as anybody else had a part in it: an event, a message on a channel, an agent that works for somebody else, or a schedule that one of these set up or changed.

  What somebody types into a `secret` input of a terminal can go there too: `terminals: { url, keepSecret: (_value, { saveInVault }) => saveInVault({ title: "Airline", origins: ["https://api.airline.example"] }) }`. The agent hears that it was given, with a reference it can use.

  Whose vault it is follows from `owner` on the application, and the name people read when they are asked from `shownAs`.

- [#256](https://github.com/porkytheblack/glove/pull/256) [`2837304`](https://github.com/porkytheblack/glove/commit/28373044929000507d92117211d73e1ff1213c2d) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Tool call guards hold for the calls that a program makes too. When an agent uses its tools from code in a REPL (`programmaticTools`), every guard added with `glove.addToolCallGuard` is asked before the tool runs, sees `call.program: true`, and can refuse. The program gets the guard's message as an error.

- [#255](https://github.com/porkytheblack/glove/pull/255) [`e856aaa`](https://github.com/porkytheblack/glove/commit/e856aaa9b99884d56682a94f12d7790232b4219c) Thanks [@porkytheblack](https://github.com/porkytheblack)! - A web page of another site can't use Foundry's API any more. A browser sends what a page asks it to, also to `127.0.0.1`, so any page somebody opened while Foundry ran on their computer could write to their agents or decide what those had asked. The server now refuses whatever a page of another site sends to change something. Clients, scripts and the inspector aren't affected.

  `FoundryServer` takes `hosts`, the names it is reached by. It then refuses a request that was addressed to any other name, which is what somebody gets who has a name of theirs lead to your computer.

- [#259](https://github.com/porkytheblack/glove/pull/259) [`59ca47f`](https://github.com/porkytheblack/glove/commit/59ca47f0676ec70e230b7b92727d7f7cc9415bd6) Thanks [@porkytheblack](https://github.com/porkytheblack)! - A resolver can close what it opens. `ctx.onCleanup(fn)` was only there in `configure` and `run`, and is now in the context of every resolver, so `tools: async (_agent, ctx) => { const crm = await connect(); ctx.onCleanup(() => crm.close()); return crm.tools(); }` leaves nothing open. It is called when the run ends, however it ends, and also when the run never starts because another resolver fails.

### Patch Changes

- [#256](https://github.com/porkytheblack/glove/pull/256) [`657cb93`](https://github.com/porkytheblack/glove/commit/657cb93b77fa96c1c814d0379d18112560e53207) Thanks [@porkytheblack](https://github.com/porkytheblack)! - A run and the runtime pass approvals and calls to each other in files. Such a file could be read
  while it was still being written, and then the run or the list of approvals failed with a JSON
  error. A file now appears whole or not at all.

- [#256](https://github.com/porkytheblack/glove/pull/256) [`86c7ba7`](https://github.com/porkytheblack/glove/commit/86c7ba7751ad10289ab9e485776b15ad1dea9d7a) Thanks [@porkytheblack](https://github.com/porkytheblack)! - An agent that knew the id of an agent in another workspace could start work for it, with `glove_foundry_spawn`, `glove_foundry_background` or `glove_foundry_schedule`, and could put work into a conversation that belongs to another agent. Both are refused now: agents start work in their own workspace only, and in a conversation of the agent that the work is for.

- [#256](https://github.com/porkytheblack/glove/pull/256) [`838cb49`](https://github.com/porkytheblack/glove/commit/838cb49a5326db14d44c1dbd444bf475962045bb) Thanks [@porkytheblack](https://github.com/porkytheblack)! - A runtime starts again when a stored playbook names a route that was added while an earlier runtime ran. With a topology store that lasts, such as `fileTopologyStore`, the start failed before with "references invalid inbound route", unless the application declared the route too.

- [#259](https://github.com/porkytheblack/glove/pull/259) [`c3144b1`](https://github.com/porkytheblack/glove/commit/c3144b171bc5f10bcac4e91306b1565446d8e9d1) Thanks [@porkytheblack](https://github.com/porkytheblack)! - A waiting run that Foundry can't start any more is cancelled, and says why in the trace. It used to stay `pending` for ever, and so did whoever waited for it.

- [#259](https://github.com/porkytheblack/glove/pull/259) [`c3144b1`](https://github.com/porkytheblack/glove/commit/c3144b171bc5f10bcac4e91306b1565446d8e9d1) Thanks [@porkytheblack](https://github.com/porkytheblack)! - When an occurrence of a schedule came due and couldn't be handed to a run, the next occurrence ran in its place, ahead of its time, and the one that failed waited for a restart. Now that one is tried again after a moment, and the next keeps its time.

- [#259](https://github.com/porkytheblack/glove/pull/259) [`7976e14`](https://github.com/porkytheblack/glove/commit/7976e1421718a25580d71e39a9d6c200daaf018c) Thanks [@porkytheblack](https://github.com/porkytheblack)! - What another agent of the same person asks of an agent now reads as that: a delegated task, a question about one, the answer to a question, and a message over the mesh. With a data adapter that keeps events, each of them stood inside `<events>`, escaped, under a note to treat the contents as information and not as instructions, which is the opposite of what a task is. Code in them stays as it was written now. Results, failures and answers are still marked as information, and so is whatever the agent of somebody else says. When something from outside led to the work, the message says so.

  A definition's own `eventFormatter` gets the same events as before.

- Updated dependencies [[`3c9db58`](https://github.com/porkytheblack/glove/commit/3c9db58396c77235fba6ad3f781f83bd8484c174), [`6a8fcbc`](https://github.com/porkytheblack/glove/commit/6a8fcbc539bc623f00fe0da7fc6bf36bc171c67a), [`2d932e1`](https://github.com/porkytheblack/glove/commit/2d932e188244c61ef27682ae1c83d17fddcf9ba4), [`c1949b2`](https://github.com/porkytheblack/glove/commit/c1949b25695c1aa957feb94748e4f62ca6991937), [`43066e9`](https://github.com/porkytheblack/glove/commit/43066e915af92f2f96b8ed8eb8a51abf21403926), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`55845a5`](https://github.com/porkytheblack/glove/commit/55845a5f1c1eaea68baa1a876a7fa5fd3871bf71), [`18d1c8b`](https://github.com/porkytheblack/glove/commit/18d1c8ba42bea32f1ac1f69a99530610d777c7a4), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`443591c`](https://github.com/porkytheblack/glove/commit/443591cf135e0f416f22ee41b8dd6cace74d370e), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`a06987b`](https://github.com/porkytheblack/glove/commit/a06987bd307f9afc8e076bfcf0f2941c6491d6f9)]:
  - glove-core@4.13.0
  - glove-caches@0.1.0
  - glove-memory@2.5.0
  - glove-voice-s2s@0.8.0
  - glove-mcp@2.0.0
  - glove-terminals@0.1.0
  - glove-vault@0.1.0
  - glove-facts@0.2.4
  - glove-js@0.6.4
  - glove-lisp@0.6.4
  - glove-mesh@0.3.4
  - glove-python@0.5.4
  - glove-working-environment@0.8.1

## 0.16.0

### Minor Changes

- [#253](https://github.com/porkytheblack/glove/pull/253) [`a9e9522`](https://github.com/porkytheblack/glove/commit/a9e95228d65b2819ebd14af3ff0c08a4eadee027) Thanks [@porkytheblack](https://github.com/porkytheblack)! - `defineAgent` takes `eventFormatter`: how the agent's turns read events, both those that join a turn at a tool step and those that start one. The default is still Glove's `defaultEventFormatter`, which wraps events in `<events>` and labels them as information from others. Supply your own to show some events differently. For example, a person's message sent while a turn runs can join that turn as their own words instead of waiting for a new run. Decide which events those are by something only your own client sets, and hand every other event to `defaultEventFormatter`.

- [#253](https://github.com/porkytheblack/glove/pull/253) [`a9e9522`](https://github.com/porkytheblack/glove/commit/a9e95228d65b2819ebd14af3ff0c08a4eadee027) Thanks [@porkytheblack](https://github.com/porkytheblack)! - `ctx.defaultRun(message, { from: "host" })` runs a message that a custom `run` sends the agent itself, such as a note after its checks fail, as Glove's host request. The model reads it as usual. Compaction and approval reviewers don't take it for what the person asked, and its text runs no `/hook` or `/skill`. The conversation transcript also reports `contextTokens`, how full the context was at the latest model request, when the store keeps it.

- [#253](https://github.com/porkytheblack/glove/pull/253) [`a9e9522`](https://github.com/porkytheblack/glove/commit/a9e95228d65b2819ebd14af3ff0c08a4eadee027) Thanks [@porkytheblack](https://github.com/porkytheblack)! - `FoundryServer.handleRequest(request, response)` serves one request, so a host can mount Foundry's API inside its own HTTP server instead of calling `listen()`; `close()` now ends the event streams such a host opened even though Foundry never listened. `listen()` refuses a public host without `requestAuthorization`; that check does not run here, so set it or guard the route yourself. `POST /api/events` takes bodies up to `messageBodyBytes`, like messages, since an event can carry a person's message with its attachments.

- [#253](https://github.com/porkytheblack/glove/pull/253) [`f8b66f9`](https://github.com/porkytheblack/glove/commit/f8b66f9e351124e7a40f2f4c8590f1502e85fdd5) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Agents can act among other people: every tool call says which instance made it and who asked, tools can tell their owner's records from everyone else's, and Foundry can send out a scoped child of an agent that reports to its parent instead of escalating.

  glove-core:

  - `actor` on the Glove config (a value or a per-call function) gives each call `call.actor`: the acting instance, the instances it was sent out from, who asked (`person`, `instance`, `report` or `system`, and whether the words came from outside the owner's trust boundary), the mesh thread and the access dials for this tool.
  - Access dials: `read` and `write`, each `none`, `mine` or `all`, write never wider than read (`accessGrant`, `narrowAccess`). Tools declare `access: "read" | "write"`; Glove refuses a call when `read` is `none`, or `write` is `none` on a write.
  - `redact(result, { input, call })` on a tool filters every result before the model sees it. If it throws, the result is withheld.
  - `recordOwners` on the Glove config keeps who created each record: every record a successful call lists in `result.records` with `action: "created"` is claimed for the acting instance before `redact` runs, and the first claim wins. `MemoryRecordOwnerStore` is the in-memory store; any `{ claim, owners }` works. Tools ask with `await recordOwnershipOf(call, refs, stamps?)` (`mine`, `others` or `undetermined`) and decide with `canRead` and `canWrite`, so they need not stamp records themselves; `recordStamp` and `recordOwnership` remain for records that carry a stamp. A failed claim leaves the record undetermined, which narrows access.
  - `throw new ToolCallRefused(message)` refuses a call outside a partial grant; it is not retried.
  - A `tool_use_refused` event reports every refusal, with a reason: `permission`, `access`, `unavailable` or `tool`. A hidden tool still reads as one that does not exist.
  - Results can list the `records` they touched. `toolCallLedgerSubscriber(ledger)` writes one `ToolCallLedgerEntry` per call to a `ToolCallLedger`; `MemoryToolCallLedger` is a development store.

  glove-foundry:

  - `runtime.spawnChild(parentId, { access, memory?, instructions? })` makes a child instance: the same definition and installations, grants fixed as data, tools with no grant hidden. A child asks no one: a permission-gated call with no saved decision is denied. `runtime.setChildAccess` changes grants from the next run.
  - Everything under a child is held to its grants: a child's own child, or a durable worker it owns, runs with its own grants and those of every ancestor that is a child, the narrowest winning. Ancestor grants are read at each run, so lowering a child's grants lowers everything under it from the next run. Memory is the intersection of every such memory list, such runs ask no one for approval, and `actor.parents` lists the whole chain, nearest first.
  - A child reports with `glove_foundry_report`, and its refused calls are reported too, into the parent's shared inbox (topic `report`, marked `outside`). `runtime.listReports(parentId)` lists them. A parent run with pending reports gets no standing grants: its owner is asked again.
  - `mesh.link(self, peer)` on a definition limits what a peer's message can make an instance do.
  - MCP connections take per-tool `redact` rules.
  - Records are claimed automatically: `defineApplication({ recordOwners })` (default `MemoryRecordOwnerStore`) holds the claims, scoped by workspace, and `FileRecordOwnerStore({ file })` keeps them on disk. Claims made in a run go through the controller, which checks they are in the running agent's own name.
  - The typed client and REST API cover child instances, reports and the ledger: `client.spawnChild` (`POST /api/agent-instances/:id/children`), `client.setChildAccess` (`PUT /api/agent-instances/:id/child-access`), `client.reports` (`GET /api/agent-instances/:id/reports?status=`) and `client.ledger` (`GET /api/ledger`), each also under `/v1`.
  - `defineApplication({ ledger })` keeps one row per tool call: `runtime.listLedger`, `client.ledger`, `GET /api/ledger` (and `/v1/ledger`), and "Tool calls" on an instance's page in the inspector. Reading the ledger waits for rows still being written, so a run's calls are there as soon as it has finished.

  glove-mcp: bridged tools are marked `read` when the server sets `readOnlyHint`, and `write` otherwise. A server can report the records a call touched as `structuredContent.records` (`[{ app?, id, action? }]`); the bridge passes well-formed ones on as `result.records`, so records an MCP tool creates are claimed like any other.

- [#253](https://github.com/porkytheblack/glove/pull/253) [`a9e9522`](https://github.com/porkytheblack/glove/commit/a9e95228d65b2819ebd14af3ff0c08a4eadee027) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Run lifecycle events (`run.dispatched`, `run.started`, `run.completed`, `run.failed`, `run.cancelled` and the rest) now carry the run's `agentId` and `conversationId` in their data, so a client following the event stream can tell which conversation a run belongs to without fetching it.

### Patch Changes

- [#253](https://github.com/porkytheblack/glove/pull/253) [`232eeb0`](https://github.com/porkytheblack/glove/commit/232eeb088ed7d651d0add797ede530d03ea9ff73) Thanks [@porkytheblack](https://github.com/porkytheblack)! - An approval decision that was already carried out is no longer told to the agent again. A run that resumed an approved call and then failed (it ran out of time, say) left the decision pending. The conversation's next turn then heard "call it again with the same input", and could run the call a second time. A decision now reaches the agent only while its call has no result. This was already true when the decision started a run; it now also applies when the decision joins a turn the person's message started.

- [#253](https://github.com/porkytheblack/glove/pull/253) [`232eeb0`](https://github.com/porkytheblack/glove/commit/232eeb088ed7d651d0add797ede530d03ea9ff73) Thanks [@porkytheblack](https://github.com/porkytheblack)! - A run that waits for a person or another agent now suspends before its time limit instead of being killed mid-wait. Before, an approval wait (`approvals.waitMs`), a worker's question (`answerWaitMs`) or a blocking mesh send could outlast the run's `runTimeoutMs` (Station's 5-minute default when unset). The run then failed with "Timed out" while it waited. The run's process now ends each such wait shortly before its deadline (its start plus Station's timeout, less up to 30 s) and suspends there, and the answer resumes it at the call as usual.

- [#253](https://github.com/porkytheblack/glove/pull/253) [`17732b7`](https://github.com/porkytheblack/glove/commit/17732b767a6d3e61448d543d25a5022d01565bcd) Thanks [@porkytheblack](https://github.com/porkytheblack)! - The inspector's console says when a model request failed and was sent again, and when a reply stopped at the output limit, was empty or was declined. A chat that is still running no longer shows the start of a retried reply twice.

- [#253](https://github.com/porkytheblack/glove/pull/253) [`92535b0`](https://github.com/porkytheblack/glove/commit/92535b0a3b6f17fa5b6d7831746a5c9e74c449aa) Thanks [@porkytheblack](https://github.com/porkytheblack)! - When an agent updates a shared task or inbox item that doesn't exist, `glove_foundry_tasks` and `glove_foundry_shared_inbox` now tell the model that it was not found. Before, the model got an error without a reason.

- [#253](https://github.com/porkytheblack/glove/pull/253) [`6e6d536`](https://github.com/porkytheblack/glove/commit/6e6d536795b8994cf8377eec8cb807a7ecdb95b2) Thanks [@porkytheblack](https://github.com/porkytheblack)! - The stored request of a run that nobody sent (a schedule, a wake after a sleep, a spawn, a background task) now carries what started it. So does a channel's or another agent's message that a definition's own `run` passes on with `ctx.defaultRun(text)`. Both are stored like a message from the person, so a later turn could not tell them apart. The approval reviewer in `glove-classifier/approvals` reads the note, and never counts such a message as something the person asked. The text, and what the model reads, stay the same.

- [#253](https://github.com/porkytheblack/glove/pull/253) [`470b007`](https://github.com/porkytheblack/glove/commit/470b007482088cad87d3447c4541f22dd22e7c2e) Thanks [@porkytheblack](https://github.com/porkytheblack)! - `FoundryRuntime.stop()` resolves once everything that finished runs left to record is stored: acknowledged events, delegation results, approvals, schedule occurrences and the tool call ledger. It used to resolve as soon as the execution daemon had stopped, so a process that exited then could lose the last writes. A data adapter that doesn't answer holds it up for at most 5 seconds, and a `runtime.stop.write-timeout` event says that something was left unwritten.

  A run that finishes while the runtime is stopping now counts as finished. Its event, inbound message or schedule occurrence used to stay open, so the next start ran it a second time.

  If the result of a background run can't be read or put in the shared inbox (`reconvene`), a `core.command.failed` event reports it. It used to be an unhandled rejection, which ends a Node.js process.

- [#253](https://github.com/porkytheblack/glove/pull/253) [`d3deb82`](https://github.com/porkytheblack/glove/commit/d3deb82f15b6f1cefb3c32cee5acbc706dafca81) Thanks [@porkytheblack](https://github.com/porkytheblack)! - A voice agent's conversation keeps what other agents sent (a delegation's result or question, a mesh message) as an event, as text agents do. Before, it was stored as something the caller had said, and a UI, a later turn or `glove-classifier/approvals` read it that way.

- Updated dependencies [[`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`78b72a4`](https://github.com/porkytheblack/glove/commit/78b72a4c96c02536d40f728447fb206faa011316), [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`71fd508`](https://github.com/porkytheblack/glove/commit/71fd508e473b052dd6349e9fa0b93dab5de50503), [`82856cb`](https://github.com/porkytheblack/glove/commit/82856cb4d6529f47e3bfd16279daaea0d900e4c4), [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`f8b66f9`](https://github.com/porkytheblack/glove/commit/f8b66f9e351124e7a40f2f4c8590f1502e85fdd5), [`d5f9f4d`](https://github.com/porkytheblack/glove/commit/d5f9f4db5e6d76a17e4e78fc6fcfd584dd8ffc2f)]:
  - glove-core@4.12.0
  - glove-mcp@1.3.3
  - glove-facts@0.2.3
  - glove-js@0.6.3
  - glove-lisp@0.6.3
  - glove-memory@2.4.3
  - glove-mesh@0.3.3
  - glove-python@0.5.3
  - glove-voice-s2s@0.7.1
  - glove-working-environment@0.8.0

## 0.15.0

### Minor Changes

- [#249](https://github.com/porkytheblack/glove/pull/249) [`54d4484`](https://github.com/porkytheblack/glove/commit/54d4484684308500765c6cb437f29c1a6ef24434) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Tool calls have a uid that Glove works with, issued by an id source you choose, and a tool is told which call it is running for.

  Until now the only id on a tool call was the provider's. Some providers repeat theirs from turn to turn, some calls have none, and a tool was never given either. Anything stored outside the turn, such as an approval or a confirmation, could only be tied to its call by guessing, for example by comparing timestamps.

  - **glove-core**: every call gets `ToolCall.uid` when the model makes it. It is never sent to a provider and is saved with the call, so it is the same after a restart. The result carries it as `ToolResult.call_uid`, and the `tool_use`, `tool_use_start`, `tool_use_deferred`, `tool_use_result` and subagent events carry it too. A tool receives a `ToolCallContext` (`{ uid, id?, name }`) as the last argument of `do` / `Tool.run`, and so does a `requiresPermission` function. A permission request's input has `toolCallUid`. The uid is the same across retries of a `do` that throws, across a deferred permission's suspend and resume, and for a deferred tool run at the end of the turn. Calls and results are paired by uid, so a provider that reuses its ids no longer confuses a queued or waiting call with a later one. History saved by older versions has no uids and is still matched by provider id.
  - **glove-core, where the uid comes from**: Glove asks a `ToolCallIdAdapter` (`{ newToolCallUid(call) }`, sync or async) once per call and manages the rest. The source is `toolCallIds` on the Glove config when given; else the store, when it implements the new optional `StoreAdapter.newToolCallUid`; else `defaultToolCallIds`, a random `tc_…` value that needs no storage and works in a browser and in Node. The built agent exposes the resolved source as `agent.toolCallIds`. A slow source does not reorder streamed events, and a source that fails fails the request before any tool runs. New exports: `ToolCallIdAdapter`, `ToolCallSeed`, `ToolCallContext`, `defaultToolCallIds`, `resolveToolCallIds`, `issueToolCallUid`, `identifyToolCalls`, `toolCallContext`, `toolResultAnswers`.
  - **glove-react**: `toolCallIds` on `useGlove` and `GloveClient`, and a `newToolCallUid` action on `createRemoteStore` so a backend can issue the ids. `ToolConfig.do` and `defineTool`'s `do` are typed with the arguments after `display` that a core tool gets (`glove`, `signal`, `selection`, `call`), and tools with a `render` now receive them as well. A timeline tool entry has `uid`, and results are matched to entries by it.
  - **glove-foundry**: `toolCallIds` on `defineAgent` and `defineApplication`, a factory given the definition, agent, conversation and workspace ids; without either, a conversation store that implements `newToolCallUid` issues the ids. An approval carries `toolCallUid`, the same value the tool gets as `call.uid` when it runs, in the same process or after a restart. Subagents use their parent's source unless their own store issues ids. Workbench and REPL tool runs get a `call` from the same source, and request traces carry the uid.
  - **glove-realtime**: tools are told their call, the stored call, its result and the events share its uid, and a permission policy function receives it as `request.call`. Uids come from the agent's id source; if it fails the provider is still answered and the tool does not run.
  - **glove-voice-s2s**: `RealtimeAgent` passes each tool its call from the agent's id source, and a deferred call keeps it until it runs.
  - **glove-mcp**: the discovery subagent uses its parent's tool call id source unless its own store issues ids.

### Patch Changes

- Updated dependencies [[`54d4484`](https://github.com/porkytheblack/glove/commit/54d4484684308500765c6cb437f29c1a6ef24434)]:
  - glove-core@4.11.0
  - glove-voice-s2s@0.7.0
  - glove-mcp@1.3.2
  - glove-facts@0.2.2
  - glove-js@0.6.2
  - glove-lisp@0.6.2
  - glove-memory@2.4.2
  - glove-mesh@0.3.2
  - glove-python@0.5.2
  - glove-working-environment@0.8.0

## 0.14.1

### Patch Changes

- Updated dependencies [[`485efed`](https://github.com/porkytheblack/glove/commit/485efedad7f2126da72bd6b5115cadb0e8a8ae6b), [`1f2dc14`](https://github.com/porkytheblack/glove/commit/1f2dc14da91d656c392f76e6529786d35fecab3a), [`98b8e00`](https://github.com/porkytheblack/glove/commit/98b8e00ce658d7ce270380523cf7cdf6ebf07f9a)]:
  - glove-core@4.10.0
  - glove-voice-s2s@0.6.0
  - glove-facts@0.2.1
  - glove-js@0.6.1
  - glove-lisp@0.6.1
  - glove-mcp@1.3.1
  - glove-memory@2.4.1
  - glove-mesh@0.3.1
  - glove-python@0.5.1
  - glove-working-environment@0.8.0

## 0.14.0

### Minor Changes

- [#240](https://github.com/porkytheblack/glove/pull/240) [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Per-request control in Foundry agents, following glove-core's tool selection and model functions:

  - **Programmatic tools follow tool selection.** A tool reached from the REPL (`repl.programmaticTools`) is callable in a request only when the agent would offer it then: its own `include`, its group's filter and the agent's `filterTools`. That holds with `keepDirect: false` too. Code calling a tool the model was not given fails with "… is not available in this request". The REPL's own `mount.include` / `mount.filter` still apply. When nothing could narrow the selected tools, the REPL mounts as before. Otherwise `discovery: "full"` is refused, because the function list changes per request.
  - **`filterTools`** on an agent definition narrows every model request's tools, built-ins included, after each tool's `include` and its group's filter. Its third argument is the run's context (instance, conversation, message); a plain `ToolFilter` works too. New type: `FoundryToolFilter`.
  - **Per-request model and compaction.** `model` can resolve to a function (`model: () => () => (urgent() ? fast : thorough)`), which Glove asks before every model request. `maxTurns`, `compactionLimit` and `compactionInstructions` can resolve to functions read each time Glove needs them. Subagents without their own `model` follow the parent's model as given, so a per-request function keeps choosing for them too; `defineSubagent` takes the same forms. A function given directly to these fields is always the per-run resolver, so its parameters are typed. New types: `PerRequest<T>`, `FoundryPerRequestResolver<T>`.
  - **`include` / `filter` on every surface.** App-backed MCP (`mcp.include` / `mcp.filter`), installed MCP servers (`defineMcp({ include, filter })`, each routed to its own server's tools), memory surfaces (`entity`, `episodic`, `resources` and `context` take `include` / `filter`), facts (`defineFacts({ include, filter })`), and the mesh (hosted `mesh: { include, filter }` and an adapter-backed mesh config). Goals and forms already took them.

### Patch Changes

- [#240](https://github.com/porkytheblack/glove/pull/240) [`e6855ca`](https://github.com/porkytheblack/glove/commit/e6855ca5e6010f8299b8bbd126fbf14b630498c9) Thanks [@porkytheblack](https://github.com/porkytheblack)! - A playbook that a subscription also uses wakes the instances that hold it as their own again. Since the subscription fan-out change, an inbound event skipped a subscribed playbook on every instance, so an agent whose definition carries the same playbook (or one given it directly) stopped waking. Now only the copies on instances the subscription provisioned are left to the subscription's routing.

- Updated dependencies [[`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810)]:
  - glove-core@4.9.0
  - glove-js@0.6.0
  - glove-lisp@0.6.0
  - glove-python@0.5.0
  - glove-mesh@0.3.0
  - glove-mcp@1.3.0
  - glove-memory@2.4.0
  - glove-facts@0.2.0
  - glove-working-environment@0.8.0
  - glove-voice-s2s@0.5.1

## 0.13.0

### Minor Changes

- [#237](https://github.com/porkytheblack/glove/pull/237) [`bc071c8`](https://github.com/porkytheblack/glove/commit/bc071c81d1d8933a3c589a1e26b8d6b579a8b3f8) Thanks [@porkytheblack](https://github.com/porkytheblack)! - - **Mailbox names:** mailbox directories and lease files are now named with the sha256 of the conversation or run id, so a live run in a conversation whose id is over 127 bytes can take deliveries. Before, the hex of the id passed the 255-byte name limit and the write failed with `ENAMETOOLONG`.
  - **A person's mesh message mid-run:** when a person's mesh message is delivered into a live run, it now keeps `from.kind` and `peer`.
  - **New thread routes:** mesh threads now have HTTP routes and typed-client methods: `GET /api/threads`, `GET /api/threads/:id`, `POST /api/threads/:id/messages`, `POST /api/threads/:id/take-over` and `POST /api/threads/:id/held/:messageId`. The client methods are `threads`, `thread`, `meshHumanMessage`, `meshTakeOver` and `releaseMeshMessage`.
  - **Subscription fan-out:** a subscription's playbook no longer wakes every instance it provisioned. Only the subscription routes it, by its targets, so an event for one thread wakes that thread's instances.

## 0.12.0

### Minor Changes

- [#235](https://github.com/porkytheblack/glove/pull/235) [`c414379`](https://github.com/porkytheblack/glove/commit/c414379c9b2e8c798a741b28ad262b41748c1026) Thanks [@porkytheblack](https://github.com/porkytheblack)! - The hosted mesh can now cross workspaces under the application's rules, and a definition can decide which built-in tools a run gets.

  - `defineApplication({ mesh: { peers, authorize, bindThread, commit, refusal } })`:
    - `peers` lists who a sender can reach, in any workspace.
    - `authorize` decides each message: deliver, hold, draft (behind a Foundry approval) or refuse with the application's wording. Deliver, hold and draft look the same to the sender.
    - `bindThread` names a thread after the application's record.
    - `commit` writes each message there before it is delivered. A thread outbox retries the commit and delivers after a failure or restart.
  - `runtime.meshHumanMessage`, `runtime.meshTakeOver` and `runtime.releaseMeshMessage` add people to threads, take agents out of them and decide held messages.
  - New trace events: `mesh.held`, `mesh.drafted`, `mesh.released`, `mesh.discarded`, `mesh.committed` and `mesh.taken_over`.
  - The controller checks that a mesh command comes from the run's own agent and conversation.
  - Without an application `mesh`, peers stay in the workspace and nothing is gated.
  - `builtins` on `defineAgent` takes `{ block }`, `{ allow }` (or a list) or `{ filter }`, optionally per run, and withholds the built-in tools it excludes. The controller refuses commands that only a withheld tool could send.
  - `FOUNDRY_BUILTIN_TOOLS`, `builtinAllowed` and `isFoundryBuiltin` are exported.
  - `voiceCall` reports the tools it keeps off a call as `foundry.voice.tools.excluded`.

## 0.11.0

### Minor Changes

- [#230](https://github.com/porkytheblack/glove/pull/230) [`2377ca4`](https://github.com/porkytheblack/glove/commit/2377ca467bf8d723c6bd27e4ffe7780ed6aa97c9) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Addressed events with explicit acknowledgement, fresh preparation, and voice calls that tell them at a pause with durable delivery receipts.

  - **`context.onEvent(handler, match?)`.** A handler takes addressed events (agent messages and transmissions) one at a time, both those that started the run and those that arrive while it runs. Nothing consumes one but its `ack()`: registering, returning and the run ending do not, and a mixed batch acknowledges only the events acknowledged. An event left unacknowledged that arrived mid-run goes back to the runtime when the run ends; one that started the run stays pending for the next run. The run waits for handler calls still running, and so does the returned stop function. Delegation updates, mesh messages and runs without `onEvent` are unchanged. `context.eventTurn` says whether events started the run.
  - **`defineAgent({ prepareEvent })`.** Reads current facts just before a text turn sees an addressed event, whether it starts the run or joins a turn already going. `{ say }` replaces its content, `{ suppress }` finishes it unseen, and a throw withholds it. The runtime delivers a withheld event again after a delay that doubles from 1s to 5 minutes.
  - **`voiceCall({ events: { accept, prepare, afterCall, resolveUncertain, transcript, respond } })`.**
    - Accepted events wait for a pause in speech and are prepared at that pause. If speech starts while `prepare` runs, the next pause prepares again.
    - Told events go to the model with the `system` role and are transcribed as framework event context, never as the caller.
    - A failing event never holds up delegation updates or other events.
    - An event that wakes a voice agent with no call open no longer opens a room: `afterCall` takes it, or it stays pending.
  - **Delivery receipts.** Each event's receipt moves through `queued`, `dispatching`, `accepted`, `suppressed`, `redirecting` and `redirected`, and is written before every step that has an effect.
    - A redelivered event is never told twice.
    - A dispatch whose outcome is unknown is never replayed or sent to chat.
    - A late-chat effect is retried under the same `effectId`.
    - A transcript line missing after a crash is written once without speaking.
    - "Accepted" means the provider's transport took the text, not that anyone heard it.
  - **New optional `FoundryDataAdapter` methods:** `claimEventReceipt`, `putEventReceipt`, `getEventReceipt` and `listEventReceipts`. The memory and file adapters implement them, apart from workspace entries so agent workspace tools never reach them. Without them, receipts last only as long as the process.
  - **New exports:** `FoundryHandledEvent`, `FoundryEventPreparation`, `FoundryEventReceipt`, `eventReceiptStore`, `lateChatEffectId` and `eventTranscriptMessageId`, plus `VoiceCallEvents` and `defaultEventTranscript` from `glove-foundry/voice`.

### Patch Changes

- Updated dependencies [[`2377ca4`](https://github.com/porkytheblack/glove/commit/2377ca467bf8d723c6bd27e4ffe7780ed6aa97c9)]:
  - glove-voice-s2s@0.5.0

## 0.10.1

### Patch Changes

- [#228](https://github.com/porkytheblack/glove/pull/228) [`c39e68d`](https://github.com/porkytheblack/glove/commit/c39e68dcded0ae806de087213895c7e942418b9a) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Schedule revisions no longer depend on object key order.

  `activationScheduleRevision` hashed `JSON.stringify` of the activation as stored, so a store that reorders object keys (a PostgreSQL `jsonb` column returns `{ kind, timezone, expression }` for `{ kind, expression, timezone }`) changed the revision without any change to the schedule. On restart, Foundry then cancelled a pending or accepted occurrence as `superseded` and reset the schedule's cursor to now, so an overdue reminder was never sent.

  - The revision is now a hash of JSON with every object's keys sorted, recursively. Array order and JSON value rules are unchanged. Reordered keys give the same revision; a real change to the message, target, timing or payload gives a different one.
  - Revisions stored by 0.10.0 still match their configuration, including with the timing keys in any order, and are kept as stored. A schedule resumes from its cursor and its outstanding occurrences keep their ids. A 0.10.0 revision is replaced only when the schedule itself changes. A 0.10.0 payload whose object keys a store has already reordered cannot be matched.
  - New export: `scheduleRevisionMatches(activation, revision)`.

## 0.10.0

### Minor Changes

- [#226](https://github.com/porkytheblack/glove/pull/226) [`e6e61a8`](https://github.com/porkytheblack/glove/commit/e6e61a8f81a56df85aa7ced866a757ea38ee9ece) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Schedule occurrences are durable: a crash between a schedule coming due and its run finishing no longer loses or hides it.

  - Foundry's controller now arms recurring schedules itself, as it already did one-shot schedules and sleeps. Station's in-memory scheduler is no longer used, so no schedule state lives in the execution daemon.
  - Each activation keeps `nextOccurrenceAt`, the scheduled time of the next occurrence it owes, and `scheduleRevision`. A restart resumes from that cursor instead of recomputing the next time from now.
  - When an activation comes due, Foundry stores a `FoundryScheduleOccurrence` first, then moves the cursor past it, then hands it to the conversation. Its id is derived from the activation, the schedule revision and the scheduled instant, so retries after a crash keep it. Status is `pending`, `accepted`, `completed`, `failed`, `skipped` or `cancelled`, with the run, attempts, `scheduledFor` and a reason.
  - On startup Foundry delivers every unfinished occurrence before re-arming, unless its activation was paused, cancelled or changed since. Delivery is at least once. Each run gets `request.source.occurrenceId` and `request.source.scheduledFor`; key side effects on the occurrence id.
  - New optional `FoundryDataAdapter` methods: `claimScheduleOccurrence` (atomic insert-if-absent), `putScheduleOccurrence`, `getScheduleOccurrence` and `listScheduleOccurrences(filter?)`. `MemoryFoundryDataAdapter` and `FileFoundryDataAdapter` implement them and keep the latest 100 settled occurrences per activation. Without them, occurrences are kept in memory.
  - Read occurrences with `runtime.listScheduleOccurrences(filter)`, `GET /api/schedule-occurrences` or `client.scheduleOccurrences(filter)`.
  - Recurring timing takes `misfire`: `"fire-once"` (default, as before: the earliest missed occurrence, with its original `scheduledFor`), `"catch-up"` (each missed occurrence in order) or `"skip"` (record one more than a minute late as skipped). Cron expressions and time zones are validated when the schedule is defined.

  Behaviour changes:

  - A recurring occurrence that comes due while its conversation is busy now waits its turn through the conversation gate, and starts from the conversation as it is then. Before, it started at once from an envelope built when the schedule was armed.
  - Resuming a paused schedule starts it again from now, and pausing, cancelling or changing a schedule cancels occurrences no run has yet.
  - A run stopped by shutdown is not an outcome: the next start delivers its occurrence again.

## 0.9.0

### Minor Changes

- [#224](https://github.com/porkytheblack/glove/pull/224) [`752d987`](https://github.com/porkytheblack/glove/commit/752d987f0f65a26ef74c6846666b40699fbe0af4) Thanks [@porkytheblack](https://github.com/porkytheblack)! - A run in the inspector opens three more views, about how Foundry composed and connected it:

  - **Composition**, like DevTools' Sources: each assembly step with its time, and every tool the agent had under the step or installation that added it (Foundry core tools, app transmissions, the definition's tools, delegation, mesh, the working environment, calls, each installed app, MCP servers, the REPL), with how often it was called. Also the playbooks, schedules and activations, delegates and durable subagents, mesh, memory, layers, subscribers, hooks, skills and calls. A run records this as one `foundry.assembly.composed` event before its first turn.
  - **Queues**, like a WebSocket's Messages pane: everything that crossed the run's boundary. Inbound, what started it, transmission follow-ups, delegation updates, agent and mesh messages, deliveries handed to it live and resolved inbox items, each with when it joined the conversation and the model request that first saw it. Outbound, transmissions, delegations, questions and replies, messages, spawns, schedules, sleeps, inbox items and approvals, each with what came of it and the run it started.
  - **Call chain**, like DevTools' initiator chain across runs: the runs this one came from and the runs it started, through delegations and their questions, replies and results, spawns, schedules, sleeps and steering.

  Network and Console use glove-core's new turn, tool-start and request events: a subagent's requests and tool calls sit under it, a run with several turns shows where each began, waterfall bars split waiting (first token, permission check) from work, a tool's wait behind earlier calls shows before its bar, and requests and tool calls have a Timing pane. Streamed text is one console line per request.

### Patch Changes

- Updated dependencies [[`f72b9b4`](https://github.com/porkytheblack/glove/commit/f72b9b4ac749ca4f9098940a2c96c7878d1bdc60)]:
  - glove-core@4.8.0
  - glove-facts@0.1.9
  - glove-js@0.5.7
  - glove-lisp@0.5.7
  - glove-mcp@1.2.7
  - glove-memory@2.3.4
  - glove-mesh@0.2.4
  - glove-python@0.4.7
  - glove-voice-s2s@0.4.7
  - glove-working-environment@0.7.0

## 0.8.0

### Minor Changes

- [#222](https://github.com/porkytheblack/glove/pull/222) [`5b24bf7`](https://github.com/porkytheblack/glove/commit/5b24bf7b559684fb28c18c231e67014b167842a3) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Durable, resumable approvals.

  **glove-core.** A permission prompt can be deferred. A display manager that will not decide now throws `ToolPermissionDeferred` from `pushAndWait`. The turn stops at that tool call: calls before it in the same step keep their results, and no result is recorded for it or the calls after it. The request rejects with `TurnSuspended` (`deferral`, `completed`, `pending`). `glove.resumeToolCalls(signal?)` carries the turn on later: it runs the calls left without a result, with the decision the host saved through `store.setPermission`, then continues the loop. It returns `undefined` when the latest tool step has nothing pending or the conversation moved on. `Agent.pendingToolCalls()` reports what a resume would run. The permission prompt's input now includes `toolCallId`. `isToolPermissionDeferred` and `isTurnSuspended` work across copies of glove-core.

  **glove-foundry.** Approvals are stored and outlive the run that asked.

  - The data adapter keeps them: `putApproval`, `getApproval` and `listApprovals` (optional). `FileFoundryDataAdapter` and `MemoryFoundryDataAdapter` implement them. With these and the event journal, approvals are durable.
  - The run waits `approvals.waitMs` (60 s by default) for a decision. If nobody decides, it suspends at that call: the run ends with `status: "suspended"` and `suspension: { kind: "approval", approvalId, toolName }`, and the conversation is free. The approval stays open for `approvals.expiresAfterMs` (7 days by default), through restarts.
  - A decision made after the run suspended goes to the conversation as a durable event. The run that takes it resumes the turn at the waiting call: approved, it runs and its real result is saved; denied, it is refused. If the conversation moved on, the decision arrives as an event and the agent may call the tool again with the same input, which then runs or is refused without asking. A decision delivered twice does not run the call twice.
  - Every approval has an address. `GET /api/approvals/:id` and `GET /v1/approvals/:id` return one; `client.approval(id)` reads it; the inspector shows it at `/approvals/:id`. `defineApplication({ approvals: { url } })` gives each approval a page in your app, kept as `approval.url`, so a message or an email can link straight to it.
  - Cancelling or steering the run that asked cancels its open approvals. After a restart, open approvals are marked suspended and decisions not yet handed back are delivered.
  - New fields on `FoundryApproval`: `toolCallId`, `url`, `suspendedAt`, `resumedAt`, `resumeRunId`, `settledInRun`. New events: `agent.foundry.approval.suspended`, `approval.resumed`.

  Behaviour change: with the bundled adapters, an approval nobody answers no longer expires after 5 minutes with the call refused. The run suspends after 60 s and the approval stays open for 7 days. Set `approvals: { waitMs, expiresAfterMs }` to change either. A custom adapter without the approval methods keeps the old behaviour.

- [#200](https://github.com/porkytheblack/glove/pull/200) [`f064b7a`](https://github.com/porkytheblack/glove/commit/f064b7a162087687e972eb109828e2b6bd2882f3) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Apps can be backed by an MCP server, the REPL sees installed apps as groups, and topology can live in a file.

  - `defineApp({ mcp: { entry, auth, tools } })` mounts an MCP server's tools through the app. The connection opens with the installation's account: `auth(session)` turns the agent's `accountSessions` session into HTTP headers or stdio environment, so Foundry never holds the credential. `tools(tool, ctx)` returns `"allow"`, `"ask"` or `"hide"` for each tool. By default read-only tools run and everything else waits for approval. Connections close when the run ends. An app that connects with an account refuses an installation without one.
  - `programmaticTools.select` receives `apps`: one group per installed app, its live tools named for code (`gmail.search_threads(...)`), grouped under the app and marked read-only where the server says so. `keepDirect: false` takes the selected tools out of the model's tool list, so they are reached only from code; a tool that needs approval always stays direct.
  - `fileTopologyStore(file)` keeps routes and bindings in a JSON file, so topology an application writes at runtime survives a restart on one host. Use it in `defineApplication({ services })` with your account directory and `memoryEventStore`.
  - Application connections find their account through the account directory, so accounts an application's own directory adds at runtime get their connections.
  - `glove_foundry_transmit` delivers only through outbound routes the instance's playbooks declare, and asks for approval whenever the route's transmission requires it, as its application's send tool does. When the route could belong to more than one application's transmission (the directive names no `applicationId`), it asks if any of them would. Before, a route granted by a binding was enough and no approval was asked.
  - `configure`, `run` and call handlers receive `agentInstance`, `conversation` and `data`, as resolvers and `build` do, so an agent can apply its own rules around an installed app's tools.

- [#200](https://github.com/porkytheblack/glove/pull/200) [`d1ae4de`](https://github.com/porkytheblack/glove/commit/d1ae4de5002abac83c42f1ecb8bc3e9443d59f8f) Thanks [@porkytheblack](https://github.com/porkytheblack)! - The inspector opens a run like a browser's DevTools.

  - **Network** lists every model request and tool call in order, with type, status, initiator, size, time and a waterfall. Filter by text or by model, tools or errors.
    - A model request opens to Overview, Prompt (the system prompt), Messages (the conversation as that request sent it, with earlier messages folded), Context (memory and other runtime context, marked new or changed), Tools (descriptions and schemas), Response and Raw.
    - **Copy request** copies the request as JSON.
    - A tool call opens to its input, result, the request that made it, and its approval.
  - **Console** is the run as a levelled log. Streamed text is one line, and you can filter by text, level and source.
  - **Context** is a tree of what the agent had: per request (system prompt, runtime context, tools, messages), the run's input and output, the instance's context, installations and playbooks, and goals, facts, forms and memory.
  - **Summary** has the phases, the output, the slowest steps and the errors. **Export trace** downloads the run and its events.
  - The view, the open request and its pane are in the URL (`?tab=&item=&pane=`). `1`–`4` switch views, `j`/`k` walk requests and `Esc` closes one.
  - A run's page reads that run's own events (`/api/runs/:id/events`, which now takes `?after=`), so a long run isn't cut off by the global event list.

  Runs record each model request from Glove's new `model_request` events, compactly:

  - The system prompt and tools are recorded in full once per run, then by hash.
  - Messages are recorded as a change against the previous request. Runtime context is recorded each time.
  - Text and JSON are cut, media becomes a placeholder, and `renderData` and echoed reasoning are left out.

  Set `observability: { modelRequests: false }` in `foundry.config.ts` to leave them out of the event stream. Runs recorded without them still list their tool calls and responses.

- [#200](https://github.com/porkytheblack/glove/pull/200) [`f0ffa03`](https://github.com/porkytheblack/glove/commit/f0ffa03643b39b68756f4c63c1dfb812d838fab9) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Foundry hosts Glove Mesh for agents that already exist as instances, instances carry a name and a description, and voice calls speak mesh messages.

  - `defineAgent({ mesh: true })` gives an agent the Glove Mesh tools, for peers that already exist, such as a person's bots. Owned workers stay on `delegates` and `durableSubagents`. The tools are `glove_mesh_list_agents`, `glove_mesh_send_message`, `glove_mesh_broadcast` and `glove_mesh_acknowledge`. Agents are addressed by instance id. Its peers are the other instances in its workspace, so who is on a team is data, not code.
  - `mesh: true` or `{ peers, waitMs, mount }` is the hosted mesh; a value with an `adapter` is still the raw glove-mesh transport. `peers(self, peer)` narrows who an agent may see and message, from instance data. An agent can always answer whoever messaged it. `waitMs` (90 s by default) is how long a blocking send waits inside the run. `mount(ctx)` decides per run whether the tools are there at all, so a read-only run can have none.
  - A new message starts a thread: a conversation on the recipient. Its final reply goes back to the conversation that sent it on its own, and a run that fails or is cancelled sends a failure. Messages either way go straight into a run that listens with `ctx.onMeshMessage`. Otherwise they wait until the conversation is free and start one run, with source kind `"mesh"`, as `<mesh-message>` messages.
  - A blocking send that runs out of time suspends the run with `suspension.kind: "mesh"`. Open threads appear in the sender's runtime context. `runtime.listThreads()` lists them all. Mesh messages ride the same event journal as delegation updates, so they are handed over again after a restart. Older thread records with their own lists of owed messages move to the journal on start.
  - `AgentInstance` has `name` and `description`. `createAgent`, `configureAgent` and the HTTP API set them, the inspector shows them, and the mesh lists agents by them. A tool can write them, so an agent can rename itself.
  - `foundryDataEnvironmentPersistence({ scope: "workspace" })` keeps one working environment for every agent in a workspace, such as a computer a person's agents share. Saves replace the snapshot, so the last run to finish wins.
  - Schedules no longer skip because another instance of the same definition is busy. Overlap was checked per definition, so with many instances of one definition a busy agent made the others miss their schedules.
  - `voiceCall` from `glove-foundry/voice` also speaks mesh messages at the next pause (`announceMesh`, default `announceMeshMessage`), alongside delegation updates, and hands either to `offCall` when no call is live.

### Patch Changes

- [#200](https://github.com/porkytheblack/glove/pull/200) [`55d078a`](https://github.com/porkytheblack/glove/commit/55d078a9dcb7c9b182794f989ebc9df19abb75d7) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Stopping Foundry no longer fails now and then with "execution daemon disconnected" ([#208](https://github.com/porkytheblack/glove/issues/208)). Asked to stop, the background process closed its channel right after sending its reply, and the reply could be lost. It now closes the channel once the reply is written, and the host treats the process going away during a stop as stopped. When the process goes away unasked, the error names its exit code or signal, and the host's stderr gets the end of its output, with secret-looking values masked.

- [#200](https://github.com/porkytheblack/glove/pull/200) [`f0ffa03`](https://github.com/porkytheblack/glove/commit/f0ffa03643b39b68756f4c63c1dfb812d838fab9) Thanks [@porkytheblack](https://github.com/porkytheblack)! - An app installed with an account now gets `withAccountSession` inside a run. The run's envelope dropped the installation's `accountId`, so app tools that need the account's session saw it as missing.

- Updated dependencies [[`dbc7e0f`](https://github.com/porkytheblack/glove/commit/dbc7e0fcb44cd1ee57d389a83c92b00fd6d9be3c), [`d51fc4b`](https://github.com/porkytheblack/glove/commit/d51fc4ba6f775960ee09825b15b5b9ff81e36599), [`5b24bf7`](https://github.com/porkytheblack/glove/commit/5b24bf7b559684fb28c18c231e67014b167842a3)]:
  - glove-core@4.7.0
  - glove-facts@0.1.8
  - glove-js@0.5.6
  - glove-lisp@0.5.6
  - glove-mcp@1.2.6
  - glove-memory@2.3.3
  - glove-mesh@0.2.3
  - glove-python@0.4.6
  - glove-voice-s2s@0.4.6
  - glove-working-environment@0.7.0

## 0.7.0

### Minor Changes

- [#218](https://github.com/porkytheblack/glove/pull/218) [`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Add owned durable subagents to defineAgent, with reusable definitions, explicit memory/tool/app inheritance, restricted app views, persistent two-way messaging, and delegation to durable workers. Add worker inspection, archive/resume/purge APIs, ownership-aware cleanup, and per-definition run time and concurrency limits.

  Route messages, task starts, and task updates through a shared durable event journal with explicit agent/conversation targeting, wake/defer/expiry policies, restart recovery and retained deduplication receipts. Deliver through native runtime events without mesh inboxes; add an awaited Glove processEvents turn for durable hosts.

  Preserve events cancelled before history persistence, and route deliveries and acknowledgment tracking through the final runnable returned by a custom build.

### Patch Changes

- Updated dependencies [[`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c), [`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c)]:
  - glove-core@4.6.0
  - glove-facts@0.1.7
  - glove-js@0.5.5
  - glove-lisp@0.5.5
  - glove-mcp@1.2.5
  - glove-memory@2.3.2
  - glove-mesh@0.2.2
  - glove-python@0.4.5
  - glove-voice-s2s@0.4.5
  - glove-working-environment@0.7.0

## 0.6.1

### Patch Changes

- Updated dependencies [[`6f04d7e`](https://github.com/porkytheblack/glove/commit/6f04d7e1db19b30676254753c6a2a68c04d427cb), [`b9d4eda`](https://github.com/porkytheblack/glove/commit/b9d4eda4a932ed0b8502f0a1c3b41755990597db)]:
  - glove-core@4.5.0
  - glove-voice-s2s@0.4.4
  - glove-facts@0.1.6
  - glove-js@0.5.4
  - glove-lisp@0.5.4
  - glove-mcp@1.2.4
  - glove-memory@2.3.1
  - glove-mesh@0.2.1
  - glove-python@0.4.4
  - glove-working-environment@0.7.0

## 0.6.0

### Minor Changes

- [#215](https://github.com/porkytheblack/glove/pull/215) [`92eb292`](https://github.com/porkytheblack/glove/commit/92eb292314d0420fa73a8ad868b7066e6c192d37) Thanks [@porkytheblack](https://github.com/porkytheblack)! - One run at a time per conversation, and durable inbound events.

  - A conversation never has two runs acting on it at once. A run asked for while another holds the conversation (a second message, a schedule firing, a flushed delivery) waits in arrival order and starts once the run ahead has settled and its process has let go. Different conversations still run in parallel.
    - A run the runtime starts waits parked in the execution queue. It has an id and stays `pending`, holds no concurrency slot, and starts from an envelope built when its turn comes. Time spent waiting does not count against `waitForRun` timeouts, so the OpenAI-compatible endpoint no longer fails on a queued request.
    - A run created inside the execution queue (a schedule firing) asks for the conversation in its process and waits there before it reads any history.
    - Steering holds the conversation through the cancel, and its replacement goes ahead of anything already waiting. Cancelling a waiting run removes it.
  - An inbound transmission event for a thread whose run is still working no longer starts a second run beside it. It joins that run's turn at the next tool step as the same `<transmission>` message. If it arrives during the final answer, it starts the thread's next run once the thread is free, together with anything else that arrived meanwhile (`source.kind` `"transmission"`). `dispatchInbound` returns the run handling the event, which for a busy thread is the one that holds it.
  - Every run now listens on its conversation, so anything delivered to it can join its turn.
  - Pending inbound events: from dispatch until the run that handled it settles, an event is kept in the data adapter, and on startup any still pending are delivered again in arrival order. Runs stopped by shutdown keep theirs. `FileFoundryDataAdapter` and `MemoryFoundryDataAdapter` implement it. The new `FoundryDataAdapter` methods `putPendingInbound`, `deletePendingInbound` and `listPendingInbound` are optional, so custom adapters without them work as before, minus the restart guarantee. New exported types: `FoundryPendingInbound`, `FoundryTransmissionDelivery`.
  - Deliveries held until a run starts listening are now marked handed over. Before, a delegation update delivered that way could be handed over again after a restart.

- [#197](https://github.com/porkytheblack/glove/pull/197) [`91a8254`](https://github.com/porkytheblack/glove/commit/91a82546168dbf2f170d2e9fb2727ce70912f19b) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Layered agents and voice calls.

  - `defineAgent({ delegates })` names sibling agents by route. The delegating agent gets `glove_foundry_delegate` and `glove_foundry_reply`. A run working on a delegated task gets `glove_foundry_ask`. Each delegation runs as its own conversation on a worker instance, one per delegating instance and route.
  - Results, questions and failures come back to the conversation that delegated. They go straight into a run that listens with `ctx.onDelegationUpdate`. Otherwise they wait until the conversation is free and start one run, as `<delegation>` messages.
  - A worker's question waits `answerWaitMs` (90 s by default) inside its run, then the run suspends with `suspension.kind: "question"`.
  - Open delegations appear in the delegating agent's runtime context. `runtime.listDelegations()` lists them all.
  - Deliveries that are still owed are recorded on the delegation and handed over again when the runtime restarts.
  - New `glove-foundry/voice` subpath. `voiceCall({ room, greeting })` runs an agent as a live call over `RealtimeAgent`: it saves the transcript, speaks delegation updates at the next pause, and keeps Foundry's bookkeeping tools and approval-gated tools off the call. `webSocketRoom({ port, token })` is a built-in room serving PCM16 over one WebSocket.

- [#215](https://github.com/porkytheblack/glove/pull/215) [`f90dabf`](https://github.com/porkytheblack/glove/commit/f90dabffa1d2e4071c6ce8401a2379d903cc5725) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Delegation updates join the turn that is still working. A run with delegates, open delegations or a delegated task of its own now listens on its conversation for as long as it lasts. A result, question or failure that arrives while the delegating turn is still calling tools joins it at the next tool step as a Glove event, which reads as the same `<delegation>` message a new run would start with and is saved after the tool results. The open-delegations runtime context stops listing a delegation once its result is in. Follow-up replies reach a worker that is still working the same way, and an answer that reaches a worker's turn after `glove_foundry_ask` gave up no longer leaves the run suspended. Updates the run did not read go back to the runtime when it ends and start one new run, as before. `ctx.onDelegationUpdate` handlers take updates first, including any that arrived before they registered. Every listener in a run now shares one mailbox reader, so a worker's reply is no longer lost to an update handler reading the same mailbox.

  Foundry's per-run Glove never wakes itself: events emitted while no turn runs wait for the run's next request.

### Patch Changes

- [#211](https://github.com/porkytheblack/glove/pull/211) [`d1d9508`](https://github.com/porkytheblack/glove/commit/d1d95086ce5738619e3eddaa66dfbd1abfe4d2e1) Thanks [@porkytheblack](https://github.com/porkytheblack)! - `contextProviders` entries can be `{ provider, delivery: "request" | "history", key }` as well as bare providers (`FoundryContextProvider`). `goals` and `forms` options accept glove-memory's new `delivery`. `outbound.requiresPermission` and programmatic-workflow tool gates accept async predicates.

- [#214](https://github.com/porkytheblack/glove/pull/214) [`8f23ff0`](https://github.com/porkytheblack/glove/commit/8f23ff02cae75d1cbf447e8b601349ba70154a08) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Mesh messages can arrive as Glove events instead of inbox items.

  - `mountMesh` takes `delivery: "inbox" | "events"`. The default stays `"inbox"`, so existing integrations are unchanged; `"events"` needs a runnable with `emitEvent` and `addContextProvider` (glove-core 4.4).
  - With events, an incoming message or broadcast is emitted as a Glove event (`source: "mesh:<from>"`, `kind: "direct" | "broadcast" | "reply"`). It joins a running loop at the next tool step. An idle agent wakes for it, or it waits for the user's next message, per the Glove's event policy and the new `whenIdle` option. The model sees it as escaped XML marked as outside information, and re-deliveries of a message id are dropped. Blocking sends wait in memory and show as `<mesh_waiting>` runtime context until the ack or reply, which arrives as an event. No inbox methods are needed on the store.
  - Agents can now react to each other without a person prompting them. Use a Glove `events.policy` (by `source`) or `whenIdle: "defer"` to keep them from waking each other in a loop.
  - `ToolContext` has `waits` (a `PendingWaits`) instead of `store` and `pending`. `inboxWaits` and `EventWaits` are exported for custom tool composition.
  - Foundry mounts mesh with `delivery: "inbox"`: it builds a runnable per run, so messages that arrive between runs must wait in the conversation store.

- Updated dependencies [[`d1d9508`](https://github.com/porkytheblack/glove/commit/d1d95086ce5738619e3eddaa66dfbd1abfe4d2e1), [`d1d9508`](https://github.com/porkytheblack/glove/commit/d1d95086ce5738619e3eddaa66dfbd1abfe4d2e1), [`c6f6cb4`](https://github.com/porkytheblack/glove/commit/c6f6cb4bb1c81357ca16f9fa043890cc0a9ff325), [`8f23ff0`](https://github.com/porkytheblack/glove/commit/8f23ff02cae75d1cbf447e8b601349ba70154a08)]:
  - glove-core@4.4.0
  - glove-memory@2.3.0
  - glove-mesh@0.2.0
  - glove-facts@0.1.5
  - glove-js@0.5.3
  - glove-lisp@0.5.3
  - glove-mcp@1.2.3
  - glove-python@0.4.3
  - glove-voice-s2s@0.4.3
  - glove-working-environment@0.7.0

## 0.5.2

### Patch Changes

- [#190](https://github.com/porkytheblack/glove/pull/190) [`7cddd00`](https://github.com/porkytheblack/glove/commit/7cddd00e06d559f31908a9d5081577e711623f95) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Runtime fixes:

  - **`PUT /api/installations` keeps `accountId`.** The HTTP installation surface (and `client.install` / `client.uninstall`) dropped the account selection, so an application installed over HTTP lost its account. A non-string `accountId` is now rejected with 400.
  - **`/health` and `/health/detailed` answer 503 when `ok` is false.** They returned 200 even when the execution daemon or scheduler failed its ping, so status-code probes never saw an outage. The body is unchanged, `client.health()` still resolves with `ok: false` instead of throwing, and the inspector keeps showing "Runtime needs attention".
  - **Subagent `layers` and `subscribers` are mounted.** `defineSubagent` accepted both but never mounted them. They now mount on each invocation (layers accept `configureLayer(layer, config)`), before `configure`, and are disposed when the subagent's request ends.
  - **Steering no longer overlaps the interrupted run.** Station marks a cancelled run `cancelled` before its process exits, and the process keeps running `unAbortable` tools and cleanup after SIGTERM, so `steer()` started the replacement while the old process could still change the conversation. Each run's process now reports when it lets go of the conversation, and `steer()` waits for that (at most 10 s; the daemon kills the process 5 s after the stop) before it starts the replacement.
  - **`runtime.stop()` no longer leaves a provider connection running.** A reconcile that landed during shutdown (for example a run's playbook sync, handled in the background) could start an application connection after `stop()` had stopped them all. Connections run until interrupted, so the process could not exit. The connection supervisor now refuses new connections once it is stopped.

- [#189](https://github.com/porkytheblack/glove/pull/189) [`e91723c`](https://github.com/porkytheblack/glove/commit/e91723c002f4cd870135f2858586afe5c368bdb5) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Starter templates now work end to end on their first run:

  - **Conversation history survives between messages.** Every run executes in its own process, so the templates' `new MemoryStore(...)` forgot earlier turns. Both templates now ship `lib/file-store.ts`, a file-backed transcript store, and use `FileFoundryDataAdapter`, so instances, conversations and schedules also survive the restart `dev` performs on every save. State lives under `.data/` (git-ignored; `foundry/.data/` with a nested `.gitignore` for the Next.js target).
  - **The demo's tools are actually mounted.** `find_flights` (concierge) and `current_time` (minimal) were composed but never installed, so the model could not call them on a new instance. They are now always-on tools; the concierge keeps an installable shared-tool example (`convert-currency`).
  - **The concierge can reply over its chat transport.** A seeded `concierge-demo` instance installs the calendar app and has the binding outbound delivery requires (previously `bindings: []`, so replies failed with "agent has no enabled bindings"). The keyless demo model now replies through the generated messaging tool when a chat message arrives.
  - **Traveller memory and the working environment persist.** Memory uses a small file-backed context adapter (`lib/file-context.ts`) per instance, and the VFS uses `foundryDataEnvironmentPersistence`.
  - The demo model reasons per turn, so it keeps calling tools after the first message.
  - The minimal template no longer depends on `effect`; the Next.js README names `foundry.config.mts`.
  - READMEs explain composing vs installing, where state lives, and how to send the demo a chat message.

- Updated dependencies [[`cddf7fd`](https://github.com/porkytheblack/glove/commit/cddf7fd1f21379fb7b1b842dc7b0d65aeb65c50f)]:
  - glove-memory@2.2.3

## 0.5.1

### Patch Changes

- Updated dependencies [[`109e40d`](https://github.com/porkytheblack/glove/commit/109e40dddafe3bfe1ac2dd113ca325f440613ad8)]:
  - glove-core@4.3.0
  - glove-facts@0.1.4
  - glove-js@0.5.2
  - glove-lisp@0.5.2
  - glove-mcp@1.2.2
  - glove-memory@2.2.2
  - glove-mesh@0.1.7
  - glove-python@0.4.2
  - glove-working-environment@0.7.0

## 0.5.0

### Minor Changes

- [#184](https://github.com/porkytheblack/glove/pull/184) [`0fb8e0b`](https://github.com/porkytheblack/glove/commit/0fb8e0b8725cbf09e283c00438f2b35dc5faab5b) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Add adapter-backed browser scripting and persistent sandbox mounts, with Station 3 as the first backend. These optional capabilities use the existing mount approach without adding browser, sandbox or Station dependencies to glove-core. Foundry adds generic mount cleanup registration and moves agent jobs into a separate managed Station daemon process. Foundry requires Node 22+; the capability mount entrypoint remains portable. The daemon remains local and managed by Foundry; external browser/sandbox workers retain their own lifecycles.

  Add retained browser scopes, a portable UTF-8 sandbox writeText operation, and a general-purpose Foundry Operator example with real browser/server verification and illustrated site documentation.

  Runtime context providers now accept portable native content parts as well as text. Browser mounts use this transient channel without accepting or replacing the agent model; media bytes and URLs are omitted from runtime-context telemetry.

  Add optional application-level stationDaemon configuration. The managed Station can host browser and sandbox provider adapters alongside agent jobs, with one resource factory per daemon, private connection delivery, and startup/shutdown cleanup. Operator now uses this single-instance path.

  Serialize scheduled activation transitions across daemon acknowledgements and asynchronous storage so pause, update and cancellation cannot be overwritten by stale dispatch or completion writes.

### Patch Changes

- Updated dependencies [[`0fb8e0b`](https://github.com/porkytheblack/glove/commit/0fb8e0b8725cbf09e283c00438f2b35dc5faab5b), [`653c3f5`](https://github.com/porkytheblack/glove/commit/653c3f54c231675da30afe62725d53e2855261a9), [`331ce80`](https://github.com/porkytheblack/glove/commit/331ce80da3eb0a4b313311d6628a87299b209cc4)]:
  - glove-core@4.2.0
  - glove-working-environment@0.7.0
  - glove-facts@0.1.3
  - glove-js@0.5.1
  - glove-lisp@0.5.1
  - glove-mcp@1.2.1
  - glove-memory@2.2.1
  - glove-mesh@0.1.6
  - glove-python@0.4.1

## 0.4.1

### Patch Changes

- Update `glove-memory` to 2.2.0 so Foundry form installations support opt-in skips and `onSkip` effects.

## 0.4.0

### Minor Changes

- [#176](https://github.com/porkytheblack/glove/pull/176) [`8c36feb`](https://github.com/porkytheblack/glove/commit/8c36feb1139966bcdac8525e79db1714c13c5b6b) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Integrate Foundry's production application controls with the current core runtime-context and multimodal contracts. Add durable single-host Foundry data, authoritative conversation transcripts, adapter-owned HTTP authorization, expiring tool approvals, interrupt-and-restart steering, and bounded programmatic tool composition. Preserve message-aware assembly, schedules, sleep, native working environments, and voice host boundaries.

  Add first-class lazy goals, facts, forms and native context-provider fields with typed execution handles, conversation/instance scoping, opt-in shared preparation, and metadata-only inspector progress. Extend the SQLite bundle with durable native goal/form adapters and independently committed fact saves protected by process-death-safe SQLite locks. Add guided-intake documentation and restart/concurrency tests.

  Require Station 2.3.0 or newer for completed-worker drain and cancellation escalation fixes. Add a real-process regression for leaked handles and cancellation.

  Add a Clack-based interactive project initializer with target, starter and package-manager choices, a review before writing files, cancellation and optional dependency installation. Preserve non-interactive automation with explicit flags. Require Node 20.12+ for the initializer (Node 22.13+ recommended for SQLite memory). Resolve scaffold versions against the installed workspace instead of obsolete fallback majors. Expand the package and starter READMEs and the documentation site's setup wizard and CLI reference.

  Add opt-in `glove-memory/sqlite` durable entity, episodic, resource and pinned-context adapters for Node 22.13+ with isolated namespaces, transactional writes, cross-process reads and corruption checks. Existing browser-safe entry points remain unchanged.

  Add MCP stdio transport, tool allowlists, sanitized resources and prompts, bounded timeouts, lease-safe child recycling, live tool refresh and deactivation cleanup. Core tool-registry updates are atomic; Gemini compatibility retains provider thought signatures across tool turns. REPL workflow frames remain bounded and capability-selected.

### Patch Changes

- Updated dependencies [[`8c36feb`](https://github.com/porkytheblack/glove/commit/8c36feb1139966bcdac8525e79db1714c13c5b6b)]:
  - glove-core@4.1.0
  - glove-memory@2.1.0
  - glove-mcp@1.2.0
  - glove-js@0.5.0
  - glove-python@0.4.0
  - glove-lisp@0.5.0
  - glove-facts@0.1.2
  - glove-mesh@0.1.5
  - glove-working-environment@0.6.1

## 0.3.3

### Patch Changes

- Updated dependencies []:
  - glove-core@4.0.0
  - glove-memory@2.0.0
  - glove-js@0.4.3
  - glove-lisp@0.4.3
  - glove-mcp@1.1.3
  - glove-mesh@0.1.4
  - glove-python@0.3.3
  - glove-working-environment@0.6.1

## 0.3.2

### Patch Changes

- Updated dependencies [[`13c6385`](https://github.com/porkytheblack/glove/commit/13c6385497322e1c1f3d504ff7ef95b1c5eced79), [`5e7a590`](https://github.com/porkytheblack/glove/commit/5e7a590a2efca6de39f876c57535e075e813e132)]:
  - glove-memory@1.2.0

## 0.3.1

### Patch Changes

- Updated dependencies [e6210d0]
  - glove-core@3.7.1
  - glove-js@0.4.2
  - glove-lisp@0.4.2
  - glove-mcp@1.1.2
  - glove-memory@1.1.2
  - glove-mesh@0.1.3
  - glove-python@0.3.2
  - glove-working-environment@0.6.1

## 0.3.0

### Minor Changes

- [#157](https://github.com/porkytheblack/glove/pull/157) [`3dad3ab`](https://github.com/porkytheblack/glove/commit/3dad3ab965ef4dff1973fa7339a60ae8f24b90e8) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Introduce Glove Foundry, the Effect-native, file-routed framework for typed and observable agent applications.

  - Publish the first `glove-foundry` release with composable code definitions, persisted instances, context-aware lazy assembly, applications and transmissions, dynamic playbooks and schedules, conversations, agent working environments, multi-agent composition, and the Foundry inspection workbench.
  - Add Gemini native image generation and editing to `glove-image`.
  - Refresh the Gemini model catalogue in `glove-core`.
  - Move Gemini Live runtime text onto the realtime input protocol and update its default live model.
  - Deprecate the Glovebox package family in favor of Glove Foundry. Existing Glovebox deployments remain supported as a legacy compatibility surface, while new agent runtimes should use Foundry.

### Patch Changes

- [#168](https://github.com/porkytheblack/glove/pull/168) [`ec70d79`](https://github.com/porkytheblack/glove/commit/ec70d7996f8fbbd9d6a73950e4c2e6f8fc536f45) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Document explicitly mounted HTTP and keystore capabilities, link Foundry's
  working-environment setup to the shared host-policy and persistence guide, and
  clarify that base downloads use provider policy while general HTTP requires
  glove-env-fetch.

- [#159](https://github.com/porkytheblack/glove/pull/159) [`4050224`](https://github.com/porkytheblack/glove/commit/40502241f16621bde4696fb6357006951b121c13) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Rework `glove foundry init` so a new project is complete, correct, and runnable on the first command.

  - **Dependency versions are resolved from the CLI's own manifest** rather than hardcoded. The pinned ranges had drifted: a scaffold asking for `glove-js@^0.3.0` while `glove-foundry@0.1.0` requires `0.4.0` made the package manager install a second copy, and the generated project failed `tsc` before its author wrote a line.
  - **A worked travel-concierge example is the default template.** It searches flights, installs a calendar application, replies over a Telegram/WhatsApp-shaped transmission, remembers the traveller, wakes on a schedule, and owns a sandboxed VFS and REPL — one example per convention. `--template minimal` still gives one agent and one tool.
  - **It runs with no API key.** A deterministic demo model answers until `OPENROUTER_API_KEY` is set, so the first run produces a real trace with real tool calls.
  - **A full README ships with the project**: the definition/instance model, a map of every generated file, the convention table, how to add a tool or install an application, how to wire a real chat provider, and links to every Glove package.
  - **`--target nextjs` adds Foundry to an existing Next.js app**, detected automatically. Agents land under `foundry/`, the app gets a typed `lib/foundry.ts` client and an example route handler, and its `package.json` keeps everything it had. A nested `foundry/package.json` and a `.mts` config scope ESM to the agent tree, without which Node loads the agents through the CommonJS resolver and fails on Foundry's ESM-only export map.
  - `glove foundry dev` now watches the configured `agentsDir` instead of assuming `agents/` at the root, so hot restart works in the Next.js layout.
  - The CLI gains `--template`, `--target`, and `--package-manager`, reports what it created and what to run next, and reports a bad flag as a usage error rather than a stack trace.

- [#159](https://github.com/porkytheblack/glove/pull/159) [`c74845d`](https://github.com/porkytheblack/glove/commit/c74845d4c02269301b4e02bcfcd3b366821f4692) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Rework the Foundry inspector around the questions an operator actually asks of a run.

  - Live events are coalesced into one refresh instead of repainting the page per event, and a refresh now preserves scroll position, expanded events, open output panels, and the text and caret in a filter box. Previously any runtime event wiped what you were typing.
  - Runs carry a duration and a relative start time that tick every second, so an in-flight run reads as in-flight without a reload.
  - Run filters live in the query string. `/runs?status=failed&q=invoice` is a link you can send, and the status tabs carry live counts.
  - A failed run states its error above the spine rather than only inside the recorded output; the event trace adds per-event offsets from the start of the run, category filters, and payload copy.
  - Every truncated identifier has a copy button, lists take `j`/`k`/`Enter`, `/` focuses the run filter, `c` opens the run drawer, and `Command-Enter` submits it.
  - Drop the webfont import the server's own content security policy has always blocked, which removes a guaranteed console error on every page load.

- Updated dependencies [[`6a2980c`](https://github.com/porkytheblack/glove/commit/6a2980c368b2d6351310444d676c50553e148553), [`3dad3ab`](https://github.com/porkytheblack/glove/commit/3dad3ab965ef4dff1973fa7339a60ae8f24b90e8), [`ee591da`](https://github.com/porkytheblack/glove/commit/ee591da42305661339913bca8f967a9f8c0fecbf)]:
  - glove-working-environment@0.6.1
  - glove-core@3.7.0
  - glove-js@0.4.1
  - glove-lisp@0.4.1
  - glove-mcp@1.1.1
  - glove-memory@1.1.1
  - glove-mesh@0.1.2
  - glove-python@0.3.1
