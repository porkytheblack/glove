# glove-sql

## 0.4.0

### Minor Changes

- [#256](https://github.com/porkytheblack/glove/pull/256) [`9bd25a3`](https://github.com/porkytheblack/glove/commit/9bd25a3ccf8e04c8b7dfa6c7fac7bb6566359e5d) Thanks [@porkytheblack](https://github.com/porkytheblack)! - `glove-sql` can now be trusted with queries that somebody else wrote. `inspectQuery(sql, tables)` checks a statement without running it, and says which tables, columns and parameters it uses. `namedParameters(sql)` turns `:name` into `$1`. `MemoryBackend.create` takes `tables` to start with, `now` for a clock of your own, `maxRowsRead` to stop a query that would hold the process, and `strict` to answer as Postgres does where the engine by default answers something else. `LIMIT $1` and `OFFSET $1` work, `GROUP BY` takes the name of an output column, and `LIKE` answers at once however many `%` a pattern has. Without the new options, queries keep the answers they had.
