# Terminals and caches

An agent can answer with something to tap: a small screen it describes as plain
data, and that people open from a link. That is a terminal. A cache is a set of
tables an agent designs for itself, keeps, and shows on terminals. Both come
from packages of their own, [`glove-terminals`](../../glove-terminals/README.md)
and [`glove-caches`](../../glove-caches/README.md), which say what they are and
what can be in them. This document says how Foundry runs them. How to use them
is in the [guide](https://glove.dterminal.net/foundry/docs/terminals).

```ts
// foundry.application.ts
import { defineApplication, FileCacheStore, FileFoundryDataAdapter } from "glove-foundry";

export default defineApplication({
  name: "travel",
  data: new FileFoundryDataAdapter({ file: "./.data/foundry.json" }),
  terminals: { url: ({ token }) => `https://app.example.com/t/${token}` },
  caches: new FileCacheStore({ directory: "./.data/caches" }),
});

// agents/travel/agent.ts
export default defineAgent({
  description: "Finds and books buses",
  terminals: true,
  caches: true,
  // model, prompt, tools …
});
```

## What runs where

A run is a process that ends with the turn. People answer minutes or weeks
later. So the work is split:

| Piece | Where | How |
| --- | --- | --- |
| Opening and changing terminals, writing to caches | The run | Directly on the stores that every process shares. Afterwards the run says that it did, with an event |
| Everything that follows from it: whoever has the terminal open, terminals that show the records, playbooks that follow them | Controller | On that event |
| Taking an answer, a file, a secret | Controller | `runtime.terminals`, which the link handler and `/api/terminals` use |
| Telling the conversation | Controller | A delivery in the durable event journal. It goes to the run that is listening, or starts one |
| The call of a button | A run | Only a run has the agent's tools. It makes the calls that wait before the agent hears of the answer |
| Running out of time | Whoever looks first | There is no timer. The first read, list or press after `expires_at` puts the terminal away as expired |

Nothing here passes a live object between processes. `terminals.url`, `icons`,
`pictures` and the stores are made again in each one, because each loads
`foundry.application.ts`.

A run states its two events with `foundry.terminal.changed`
`{ id, agentId, revision }` and `foundry.cache.changed`
`{ agentId, cache, revision }`. They are how the controller learns of a change,
not how the change is kept: losing one delays a screen until its next read.
When a run ends, the controller goes on with whatever it left undone on the
terminals it touched, and at start with what any earlier process left
(`listTerminals({ work: true })` and `CacheStore.events()`).

## An answer, step by step

1. The link handler asks your `access` who this is and passes the request to
   `runtime.terminals.act(id, request, reader)`.
2. `glove-terminals` works out what the tap does from the version in storage and
   puts the result there with a compare-and-set. Of two people who press at
   once, one is first. The same request key gets the same reply.
3. The answer counts from here on. The controller hands the conversation a
   delivery and records that it did. A crash in between repeats the delivery
   under the same id, and the journal keeps one.
4. The run that takes it makes the call of the button if there is one, through
   every check the agent's own calls go through. The tap is the permission,
   unless the person came from outside. A call is made at most once: when a
   process dies in the middle, the agent is told that nobody knows how it ended.
5. The agent reads the answer with what the call returned, and its turn begins.

| Delivery | Id | When |
| --- | --- | --- |
| `answered` | `terminal:<id>:answered` | Every tab has its answer |
| `raised` | `terminal:<id>:raised:<at>` | Somebody did something the document reports with `emit` |
| `call` | `terminal:<id>:call:<tab>` | A button with a call was pressed while other tabs are still open. The run makes the call and the agent isn't told yet |

`request.source.kind` is `"terminal"` in a run that such a delivery started. An
agent whose definition has no terminals any more is still told of the ones it
opened.

A terminal that runs out of time, or that somebody closes, doesn't wake the
agent. It sees what became of it when it looks.

## When a run ends early

What somebody pressed counts from the moment it is stored, however the run ends
that is to act on it. So a call that hadn't begun is still owed, and one that
had begun is never made again: it is told to stop, and unless it still succeeds,
the agent hears that nobody knows how it ended.

| The run | Who makes the calls that wait, and tells the agent |
| --- | --- |
| Was steered | The run that takes its place |
| Failed, or its process died | Another run, after a delay that grows with each one that fails. After ten it is as after a cancel |
| Was cancelled | The conversation's next run, whatever starts it, or the first one after a restart. The cancel itself starts none |
| Stopped with the runtime | The first run after the next start |

A tool hears that it should stop through its `AbortSignal`. One that doesn't
listen ends with the run's process, which is killed after five seconds if it
isn't gone by then. The conversation's next run starts only after that.

## Whose word it is

`access` in the link handler gives `by: { id, name, outside }`. Only
`outside: false` makes somebody the person the agent works for. One person from
outside is enough to mark the whole delivery, since one note has what everybody
said. A run with that mark:

- counts as somebody else's word (`request.source.outside`),
- asks again where the person had allowed something for good, and
- can't make the call of a button that needs permission.

`speaker` on the definition says who is talking when the agent answers a
terminal for somebody. It can't take the mark back.

`owner` and `sender` on the application say whom an agent works for and who
wrote what came in by a route. Terminals and approvals use the same
answer. See [who wrote](https://glove.dterminal.net/foundry/docs/approvals#who-wrote).

## Nothing sets itself off again

A playbook can write to a cache, and another one can follow that change. So
every piece of work carries a chain of what led to it: the tap, event, schedule
or turn it began with, then each playbook and run.

| Link | Stands for |
| --- | --- |
| `tap:<terminal>` | Somebody pressed something |
| `event:<route or source>:<event id>` | Something came in from outside |
| `owner:<route>:<event id>` | The person the agent works for wrote by a route |
| `schedule:<occurrence>` | A schedule or a sleep |
| `turn:<run>` | A message from your own code |
| `playbook:<agent>:<name>` | A playbook ran |
| `run:<run>` | A run that something else led to |

A playbook runs once in a chain. The second time is refused and reported as
`playbook.chain-stopped`. The chain goes through cache changes, runs,
delegations, approvals and messages between agents. A chain keeps its last 50
links, and always the first one, the first from outside and every playbook. Each
run of a schedule begins a new chain, which keeps only that something from
outside had a part in setting the schedule up.

A run reports its chain with `foundry.run.cause` whenever something it is told
becomes part of it.

## Playbooks and caches

`caches` on a playbook is a list of writes, filled in from the event. The
controller makes them before it starts the agent:

- Each write has the key `<route>:<event>:<playbook>:<index>`, so an event that
  arrives twice is written once.
- A playbook with writes and no directive doesn't start the agent.
- A refused write is told to the agent in `<cache-writes>` with the event,
  whether or not the playbook wanted it told, because somebody has to settle it.

`cacheTransmission` makes `cache.changed` an event like any other. It has no
route, and the id `cache` is taken. `cacheChangePredicate` picks changes by
`cache`, `table`, `op` and `field`. The store keeps every change until it was
passed on. They go out oldest first for each agent, and one that fails holds
back those after it, so that playbooks hear of them in the order they were made.
The delay between tries starts at a second and doubles up to five minutes.

A new design of a cache is refused when an open terminal of the agent would lose
something it shows (`checkDesign`).

## In the data adapter

Terminals are kept by the application's data adapter, since runs and the
controller both write them. `FileFoundryDataAdapter` has the four methods. One
of your own needs them too:

| Method | Has to |
| --- | --- |
| `claimTerminal(terminal)` | Insert it if there is none with this `id`, in one step. `false`, and nothing changed, when there is |
| `getTerminal(id)` | Give it back as it was |
| `listTerminals(filter?)` | Filter by `agent` and `status`. With `work: true`, only those that `terminalHasWork` is true for |
| `replaceTerminal(terminal, revision)` | Put it in the place of the stored one only while that is still at `revision`, in one step |

[`examples/foundry-postgres`](../../../examples/foundry-postgres) has them on
PostgreSQL, with tests. `purgeAgentData` deletes the terminals of the agent.
Caches are in the `CacheStore` you give the application, and purging removes
those as well. An application whose adapter lacks the methods, or whose stores
are in memory, is refused when it is defined.

## Over HTTP

| Route | Does |
| --- | --- |
| `GET /api/terminals?agentId&conversationId&status` | Lists them, newest first |
| `GET /api/terminals/:id` | One of them |
| `POST /api/terminals/find` `{ token }` | The one a link leads to. The token is never in an address |
| `POST /api/terminals/:id/read` `{ reader }` | What this person sees |
| `POST /api/terminals/:id/acts` `{ key, revision, acts, reader }` | A tap |
| `POST /api/terminals/:id/files`, `GET …/files/:file` | A file somebody gave. The reader and the file's name are in the headers `x-terminal-reader` and `x-terminal-file` |
| `GET /api/terminals/:id/stream?after=` | New versions, as they come |
| `POST /api/terminals/:id/close`, `…/withdraw` | Ends it, or takes its link away |
| `GET`, `POST /api/caches/:agentId` | Lists caches, or gives the agent one |
| `GET`, `DELETE /api/caches/:agentId/:cache` | Its design, or delete it |
| `POST …/:cache/query`, `…/:cache/write` | Reads or changes records |

`client.terminals` and `client.caches` are the same interfaces as
`runtime.terminals` and `runtime.caches`. So an application in a process of its
own can serve the links: `createTerminalHandler({ foundry: client, access })`
from `glove-foundry/terminals`.

These routes trust their caller. Whoever may call the API may act on a terminal
as anybody, so keep it behind `requestAuthorization`, or on this machine.

## In the event log

| Event | Says |
| --- | --- |
| `terminal.changed` | A terminal has a new version, with its `revision` and `status` |
| `terminal.answered` | Which button, on which tab, and whether the person came from outside |
| `terminal.undeliverable` | Its conversation is gone |
| `terminal.failed` | What went wrong, and at what |
| `agent.terminal_opened`, `agent.terminal_draft`, `agent.terminal_dropped`, `agent.terminal_changed` | What the run did, for the inspector |
| `playbook.cache-written`, `playbook.cache-refused` | What became of a playbook's write |
| `playbook.chain-stopped` | A playbook would have run twice in one chain |
| `cache.change-failed` | A change couldn't be passed on yet |

What people typed isn't in any of them.

## Voice calls

During a call nothing the agent says is read as a terminal. It opens one with a
tool, and `onTerminalOpened` of the room puts it on the screen next to the call.
`webSocketRoom` sends `{ t: "terminal", id, url }`. Answers wait for the next
pause (`announceTerminal`). One that comes after the call goes to the transcript
or to `offCall`.

## What no test covers

- A terminal that a worker opens in work it was handed. That the worker keeps
  its terminals, and that the chain goes along with the work and comes back with
  the result, is tested.
- Any real model. The tests use scripted ones.
