# glove-caches

## 0.1.1

### Patch Changes

- Updated dependencies [[`c3bc244`](https://github.com/porkytheblack/glove/commit/c3bc2441d9a19327193577585470969640518290)]:
  - glove-core@4.14.0

## 0.1.0

### Minor Changes

- [#256](https://github.com/porkytheblack/glove/pull/256) [`6a8fcbc`](https://github.com/porkytheblack/glove/commit/6a8fcbc539bc623f00fe0da7fc6bf36bc171c67a) Thanks [@porkytheblack](https://github.com/porkytheblack)! - `glove-caches` is a new package: tables an agent designs for itself, for records that last, such as invoices, bookings or tasks. `mountCaches(glove, { store, agent })` gives the agent three tools to design a cache, write to it and query it, and `createCaches` gives your code the same without a model. Every record is checked against its table, a write happens whole or not at all, the same `key` is written once, and `if` lets a change through only while the record still holds what it did. Saved queries read the records when no agent is running. Changes raise events that carry what led to them, so nothing sets itself off again, and a new design can't lose a record without a step that says so. `FileCacheStore` keeps caches in files, and the README has a store for Postgres.

### Patch Changes

- Updated dependencies [[`3c9db58`](https://github.com/porkytheblack/glove/commit/3c9db58396c77235fba6ad3f781f83bd8484c174), [`43066e9`](https://github.com/porkytheblack/glove/commit/43066e915af92f2f96b8ed8eb8a51abf21403926), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`9bd25a3`](https://github.com/porkytheblack/glove/commit/9bd25a3ccf8e04c8b7dfa6c7fac7bb6566359e5d), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9)]:
  - glove-core@4.13.0
  - glove-sql@0.4.0
