---
"glove-foundry": minor
---

Foundry hosts caches, the tables of `glove-caches`. Give `defineApplication` `caches: new FileCacheStore({ directory })` and an agent `caches: true`. Open terminals follow the records they show. A playbook can write to a cache by itself with `caches: [{ cache, write }]`, and doesn't start the agent when it has no `directives`. What changes in a cache can match a playbook too, through Foundry's own transmission `cache` with `cacheChangedEvent` and `cacheChangePredicate`. `runtime.caches`, `client.caches` and `/api/caches` read and write the records. A transmission of your own can no longer be called `cache`.

Every run, cache write and message between agents now carries the chain of what led to it. A playbook runs at most once in a chain, so nothing sets itself off again. Work that somebody outside had a part in, such as an answer from another person or an inbound message, stays marked as such when it is handed on, and doesn't use what a person allowed for good.
