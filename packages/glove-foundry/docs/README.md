# Glove Foundry documentation

The published, task-oriented handbook lives at
[glove.dterminal.net/foundry/docs](https://glove.dterminal.net/foundry/docs).
These package-local documents provide the implementation-level companion reference.

- [Building with Foundry](./building-with-foundry.md): project layout and complete authoring flow.
- [Factories](./factories.md): agents written in YAML, with every field, the places in texts, stages and `npx glove-foundry check`.
- [Architecture](./architecture.md): definitions, instances, subscriptions, connections, and adapter boundaries.
- [HTTP files and host secrets](../../glove-working-environment/HTTP-AND-SECRETS.md): secure downloads/uploads, HTTP calls, keystore references, and per-instance storage.
- [Multiplayer instances](./multiplayer.md): child instances with fixed grants that report to their parent, the actor on every tool call, redaction, mesh link policy and the tool call ledger.
- [Terminals and caches](./terminals.md): screens an agent describes and people answer from a link, and tables it designs for itself: what runs in which process, deliveries, chains, the adapter contract and the HTTP routes.
- [The vault](./vault.md): secrets that agents use without seeing them: which process holds what, what a run may ask for, tasks and standing permission, late answers.
- [Inspector](./inspector.md): page hierarchy, runs opened like DevTools (Network, Console, Context), live updates, and the operator API.
- [Evaluation checklist](./evaluation-checklist.md): concrete review criteria and verification commands.
- [Implementation backlog](./implementation-backlog.md): remaining follow-up work, if any.

The runnable reference is [`examples/foundry-agent`](../../../examples/foundry-agent).
