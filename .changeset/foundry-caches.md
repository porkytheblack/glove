---
"glove-foundry": minor
---

Foundry hosts caches, the tables of `glove-caches`. Give `defineApplication` `caches: new FileCacheStore({ directory })` and an agent `caches: true`. Open terminals follow the records they show. A playbook can write to a cache by itself with `caches: [{ cache, write }]`, and doesn't start the agent when it has no `directives`. What changes in a cache can match a playbook too, through Foundry's own transmission `cache` with `cacheChangedEvent` and `cacheChangePredicate`. `runtime.caches`, `client.caches` and `/api/caches` read and write the records. A transmission of your own can no longer be called `cache`.

Every run, cache write and message between agents now carries the chain of what led to it. A playbook runs at most once in a chain, so nothing sets itself off again. What somebody else than the agent's own person said on a terminal stays marked as theirs when work is handed on, and that work doesn't use what the person allowed for good.
