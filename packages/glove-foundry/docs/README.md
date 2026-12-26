# Glove Foundry documentation

The published, task-oriented handbook lives at
[glove.dterminal.net/foundry/docs](https://glove.dterminal.net/foundry/docs).
These package-local documents provide the implementation-level companion reference.

- [Building with Foundry](./building-with-foundry.md): project layout and complete authoring flow.
- [Architecture](./architecture.md): definitions, instances, subscriptions, connections, and adapter boundaries.
- [HTTP files and host secrets](../../glove-working-environment/HTTP-AND-SECRETS.md): secure downloads/uploads, HTTP calls, keystore references, and per-instance storage.
- [Multiplayer instances](./multiplayer.md): child instances with fixed grants that report to their parent, the actor on every tool call, redaction, mesh link policy and the tool call ledger.
- [Inspector](./inspector.md): page hierarchy, runs opened like DevTools (Network, Console, Context), live updates, and the operator API.
- [Evaluation checklist](./evaluation-checklist.md): concrete review criteria and verification commands.
- [Implementation backlog](./implementation-backlog.md): remaining follow-up work, if any.

The runnable reference is [`examples/foundry-agent`](../../../examples/foundry-agent).
