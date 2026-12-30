---
"glove-foundry": minor
---

Foundry runs factories as Docker runs images: a factory lists the variables that it takes, is made of what is in registries, and can be added while Foundry runs.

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
