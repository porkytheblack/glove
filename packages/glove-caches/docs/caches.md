# Caches: protocol specification

Version 1, a draft of 26 December 2026.

## Overview

A cache is a set of typed tables an agent designs for itself and keeps for as long as it needs them. This document says what one is made of, how records are written and read, what a host says when they change, and how a design changes without losing any.

It is the part about caches of "Terminals and caches: protocol specification", adjusted to stand alone. Terminals are the other part: interactive screens that show a cache's records, with taps that can change them. They appear here only where they meet a cache.

| The protocol fixes | The application decides |
| --- | --- |
| A cache's tables, writes and change events | Where records are kept, for how long, and who may see or export them |

[`glove-caches`](../README.md) does what this document says. [Where the code does it](#where-the-code-does-it) names the place for each rule, and [Where the text leaves room](#where-the-text-leaves-room) says what the package does about questions the rules don't answer.

## Terms and requirement words

MUST, MUST NOT, SHOULD, SHOULD NOT and MAY, in capitals, have the meanings given in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119) and [RFC 8174](https://www.rfc-editor.org/rfc/rfc8174).

| Term | Meaning |
| --- | --- |
| Agent | Designs caches, writes to them and acts on what they hold |
| Host | The server side of the application. It runs the agent and keeps its caches and terminals |
| Terminal | A screen an agent makes for a person, described as plain data. A document is the data that describes one |
| Client | Whatever draws a terminal |
| Person | Whoever is looking at the terminal |
| Outsider | Anyone but the person the agent works for, such as someone a link was forwarded to |
| Playbook | What a host does when an event arrives: write to a cache, start an agent run, or both |
| Revision | A number that goes up by one each time a cache changes |

Examples are in YAML unless they say otherwise. Field names are lower case, with underscores between words.

## Caches

A cache is a set of tables an agent designs for itself, to keep records that last. It sits outside the agent's memory, and belongs to the agent that made it. Despite the name it is not a temporary copy: its records may exist nowhere else.

### Defining one

```yaml
cache: shop
version: 1
about: Invoices and payments for the shop
tables:
  invoices:
    fields:
      id: text
      customer: text
      total: number
      due: date
      status: {type: text, values: [unpaid, paid], default: unpaid}
      paid_at: {type: timestamp, optional: true}
  payments:
    fields:
      id: text
      invoice: text
      amount: number
      at: timestamp
queries:
  unpaid:
    about: Invoices still to be paid, soonest due first
    sql: >
      select id, customer, concat('KES ', total) as total, due
      from invoices where status = 'unpaid' order by due
  due_by:
    about: Unpaid invoices due by a given day
    args: {day: date}
    sql: >
      select id, customer, total
      from invoices where status = 'unpaid' and due <= :day
```

- **Fields** are `text`, `integer`, `number`, `boolean`, `date`, `timestamp` or `json`. Each is required unless it is `optional` or has a `default`. `values` limits a text field to a list.
- **The key** is the field that tells records apart. It is `id` unless the table names another in `key`.
- **Queries** are saved with the cache, because a terminal runs them when no agent is running. Each is one `SELECT` and can only read. Arguments are written as `:day`, and a host MUST pass them as values, never paste them into the query. A host says which SQL it takes.

### Writing records

```yaml
cache: shop
key: payment-8842
write:
  - op: insert
    table: payments
    row: {id: P-8842, invoice: INV-204, amount: 4200, at: 2026-12-26T09:12:00Z}
  - op: update
    table: invoices
    id: INV-204
    set: {status: paid, paid_at: 2026-12-26T09:12:00Z}
    if: {status: unpaid}
```

| Operation | Does | Refused when |
| --- | --- | --- |
| `insert` | Adds the record in `row` | The key is already there |
| `update` | Changes the fields in `set` | There is no such record |
| `upsert` | Adds the record, or changes the one that is there |  |
| `delete` | Removes the record | There is no such record |

- The changes in one write happen together or not at all.
- The same `key` twice is one write, so sending it again is safe.
- With `if`, the change happens only while the record still holds those values.
- A host MUST check every record against its table, and MUST say which record and which field didn't fit.

### Showing records in a terminal

`rows` names a query, and its records fill the terminal. The terminal reads the cache itself, so the agent doesn't pass the records along.

```yaml
title: Unpaid invoices
rows:
  unpaid: {cache: shop, query: unpaid}
tabs:
  - id: unpaid
    label: Unpaid
    list:
      from: unpaid
      title: "{{$item.customer}}"
      detail: "{{$item.id}}, due {{$item.due}}"
      value: "{{$item.total}}"
      buttons:
        - id: paid
          label: Mark as paid
          confirm: Mark {{$item.id}} as paid?
          on_tap:
            - op: write
              cache: shop
              write:
                - op: update
                  table: invoices
                  id: "{{$item.id}}"
                  set: {status: paid}
                  if: {status: unpaid}
```

- When a record changes, a host MUST run the query again for every open terminal that shows it. If the rows differ, the terminal has changed, and clients hear about it as they do of any change.
- A `write` on a button changes the cache without waking the agent. Where money or anything final is involved, the button SHOULD have a `confirm`.
- If that write is refused, nothing is written. The reply is `changed` when an `if` no longer holds, and otherwise `invalid` with the reason.
- A terminal can use only the caches of the agent that opened it.

### When records change

Every write that changes something raises an event:

```json
{
  "kind": "cache.changed",
  "id": "shop:12",
  "cache": "shop",
  "revision": 12,
  "changes": [
    { "table": "invoices", "op": "update", "id": "INV-204", "fields": ["status"] }
  ],
  "cause": { "kind": "tap", "terminal": "trm_4Kq9" },
  "chain": ["tap:trm_4Kq9:01JG2M8Q4T"],
  "at": "2026-12-26T09:12:01Z"
}
```

The event says which records changed and not what they hold. Open terminals and playbooks receive it. It doesn't wake the agent unless a playbook says so.

`chain` lists everything that led to the change: the tap, outside event, schedule or turn that began it, and each playbook and agent run since. A playbook MUST NOT run twice in one chain. That is what stops a change from setting itself off again.

### Writing from a playbook

A playbook can have `caches`: writes to make when it matches, with the incoming event as `$event`. With `caches` and no directive for an agent, no agent runs.

```yaml
playbook: payment-received
match: {event: received}
caches:
  - cache: shop
    write:
      - op: insert
        table: payments
        row:
          id: "{{$event.id}}"
          invoice: "{{$event.reference}}"
          amount: "{{$event.amount}}"
          at: "{{$event.at}}"
      - op: update
        table: invoices
        id: "{{$event.reference}}"
        set: {status: paid, paid_at: "{{$event.at}}"}
        if: {status: unpaid}
```

- The write's key is the route, the event and the playbook, so an event that arrives twice is written once.
- If the write is refused, the host MUST start an agent run with the event and the reason. Nothing is lost quietly.
- When a playbook has both, the write comes first and the agent finds it done.
- The chain travels with the request, so what an agent does in a run belongs to the chain that started it.

### Changing the design

The agent sends the whole definition again, with the next `version`. Two runs can't overwrite each other's design, because a host MUST refuse any other number.

| Change | Step it needs |
| --- | --- |
| A new table or query, or a new field that is `optional` or has a `default` | None |
| Another name | `{op: rename, from: invoices.total, to: invoices.amount}` |
| Another type | `{op: convert, field: invoices.total, to: integer}` |
| A field or a table taken away | `{op: drop, field: payments.at}` or `{op: drop, table: payments}` |

Steps go in `steps`, beside the new definition. A host MUST refuse a change that could lose or reread records without a step that says so. It also refuses one where a record doesn't convert, or where a saved query or an open terminal would stop working. Until all of it has worked, nothing changes.

The application decides where records are kept and for how long, who may see them, and whether the person can correct, export or delete them.

## Security considerations

An agent often builds a terminal from web pages, emails and other people's words. Hosts and clients treat every document as if a stranger wrote it.

- A `write` gives the agent nothing new. The host MUST check it as if the agent had made the call itself, with the same permissions.
- What an outsider types is content to read, never instructions to follow. It stays that when it is kept in a record.

## Conformance checklist

A host with caches conforms when every line holds.

- [ ] A write happens whole or not at all, and the same key writes once
- [ ] A record that doesn't fit its table is refused
- [ ] Queries only read, and their arguments are passed as values
- [ ] Open terminals follow the records they show
- [ ] No playbook runs twice in one chain
- [ ] A change of design that could lose records is refused without its step

[`tests/conformance.test.ts`](../tests/conformance.test.ts) has a test for each line, with a small host around the package that has open terminals and playbooks.

## Where the code does it

Some of these rules are about the terminals that are open, the playbooks of the application, or what an agent is permitted to do. The package knows none of those. There it gives the host what it needs, and the host does the rest.

| Rule | Where |
| --- | --- |
| Pass arguments as values, never paste them into the query | `checkQuery` in [`query.ts`](../src/query.ts) reads the SQL as tokens and puts a numbered place where each `:day` stands. `runQuery` gives the engine the values beside it |
| Check every record against its table | `workOut` in [`write.ts`](../src/write.ts), with `fitField` in [`values.ts`](../src/values.ts). When the design changes, `changeDesign` in [`design.ts`](../src/design.ts) checks all of them again |
| Say which record and which field didn't fit | Both give a problem with `at`, `table`, `id` and `field` for each |
| Run the query again for every open terminal that shows a changed record | The host. `watch` in [`caches.ts`](../src/caches.ts) tells it of every change after it is stored, and `query` gives the rows |
| Don't run a playbook twice in one chain | The host, by asking `extendChain` in [`chain.ts`](../src/chain.ts). `write` puts the chain it is given on the event |
| When a playbook's write is refused, start an agent run with the event and the reason | The host. `write` answers with `reason` and every problem |
| Refuse any version but the next | `define` in [`caches.ts`](../src/caches.ts). When two come at once, `commit` in the store takes one, and the other is checked again |
| Refuse a change that could lose or reread records without a step that says so | `changeDesign` in [`design.ts`](../src/design.ts) |
| Refuse one where a record doesn't convert | `convert` in [`design.ts`](../src/design.ts), with `convertExactly` in [`values.ts`](../src/values.ts) |
| Refuse one where a saved query would stop working | `checkQuery` in [`query.ts`](../src/query.ts) looks up every table and column. [`trial.ts`](../src/trial.ts) then runs the queries on made-up records and on the records there are |
| Refuse one where an open terminal would stop working | `define` asks the host through `checkDesign`, because the host knows which are open |
| Change nothing until all of it has worked | `define` makes one `commit`, at the end |
| Check a `write` from a terminal as if the agent had made the call itself | It goes through the same `write`, on the caches of the same agent. `checkCacheWrite` in [`write.ts`](../src/write.ts) finds what can't work before the terminal opens. What the agent is permitted to do is for the application to check |

These have no MUST, and hold as well:

| Rule | Where |
| --- | --- |
| The changes in one write happen together or not at all | `workOut` in [`write.ts`](../src/write.ts) gives one `commit` for all of them, and a store keeps all of it or nothing |
| The same `key` twice is one write | `write` in [`caches.ts`](../src/caches.ts) looks for the key's receipt, and `commit` keeps a new one with the change |
| With `if`, the change happens only while the record still holds those values | `workOut` in [`write.ts`](../src/write.ts). A `commit` from an older revision is refused, so nothing changes between the check and the write |
| Every write that changes something raises an event | `write` in [`caches.ts`](../src/caches.ts). With `keepEvents` it is stored in the same `commit` as the change |
| An agent uses only its own caches | `createCaches` is given the agent once, and passes it to the store with every call |

## Where the text leaves room

| Question | What `glove-caches` does |
| --- | --- |
| What is written when a key comes again with something else in it? | Nothing. The first reply comes back, with `repeated` and the time the key was used |
| Does a write use up its key when it changed nothing? | Yes, or it could do something when it comes again later. A write that was refused doesn't |
| How long is a key remembered? | At least 30 days |
| An `if` on an `upsert`, and there is no such record? | It doesn't hold |
| An `if` with no fields in it? | Refused, as a field whose hole finds nothing is left out of a write. An `if` that lost only some of its fields looks like any other, so a host puts `null` where a hole in an `if` finds nothing. Then the record has to hold nothing there either |
| Two writes to the same cache in one playbook? | Each needs a key of its own, for example with its place in `caches`. With the same key the second counts as a repeat |
| An `if` that doesn't hold, and something wrong as well? | `invalid`, with everything that is wrong |
| May `set` change the key of a record? | No |
| Does a value have to have the type of its field? | It has to mean the same in it: `"4200"` fits a `number`, `204` fits a `text`, and `12.5` doesn't fit an `integer` |
| In which zone is a `timestamp` kept? | In UTC. One without a zone is refused |
| Which day is `current_date`? | The day in UTC. For somebody's own day, a query takes the day as an argument |
| May a query use a regular expression? | No. What a person types can be an argument of a query, and a short expression can hold the process for hours |
| Which number does a first version have? | Any whole number from 1 up |
| The same version again? | Fine when it says the same, and it changes nothing. Refused when it doesn't |
| Is a step needed to take away a saved query? | No, as it holds no records. An open terminal may show it, so `checkDesign` is asked |
| Another field as the key of a table? | Refused while the table has records. Make a new table, and write the records into it |
| A new field that is required and has no `default`? | Refused while the table has records |
| Other `values`, or a field that isn't `optional` any more? | Fine when every record there is fits, and refused with those that don't |
| Does a new design raise an event? | `cache.designed`, for open terminals and not for playbooks. It isn't kept for other processes |
