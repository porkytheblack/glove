---
"glove-foundry": minor
---

Factories: agents written in YAML. A `factory.yaml` in the agents folder defines one or more agents with the fields of `defineAgent`, and names the tools, apps, playbook parts and memory of the project by their files. Foundry assembles the definitions when it starts, and they run like any other.

- `stages` take an agent through a lifecycle, such as getting to know somebody before everyday work. A stage adds to what the agent always has, and can have goals to settle before the next one.
- `{{context.company}}` in a text is filled from the agent, its conversation or its installations.
- `glove foundry check` reads every factory and lists what is wrong, with line numbers. `loadFactory` from `glove-foundry/factories` does the same in code.
- `defineAgent` takes `installations`: what a new instance has installed when it is created without any of its own.
- `fileConversations` keeps transcripts in files, as the `conversationStore` of an application.
- A project without a `foundry.application.ts` keeps its agents, conversations and transcripts under `.foundry/data`. Before, they were gone when the process stopped.
