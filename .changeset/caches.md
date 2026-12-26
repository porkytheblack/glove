---
"glove-caches": minor
---

`glove-caches` is a new package: tables an agent designs for itself, for records that last, such as invoices, bookings or tasks. `mountCaches(glove, { store, agent })` gives the agent three tools to design a cache, write to it and query it, and `createCaches` gives your code the same without a model. Every record is checked against its table, a write happens whole or not at all, the same `key` is written once, and `if` lets a change through only while the record still holds what it did. Saved queries read the records when no agent is running. Changes raise events that carry what led to them, so nothing sets itself off again, and a new design can't lose a record without a step that says so. `FileCacheStore` keeps caches in files, and the README has a store for Postgres.
