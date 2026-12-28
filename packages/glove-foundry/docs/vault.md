# The vault

People save passwords, keys and tokens for their agents, and the agents use them
without ever seeing one. [`glove-vault`](../../glove-vault/README.md) is the
package that does it, and [its specification](../../glove-vault/docs/vaults.md)
says why it is built that way. This document says how Foundry runs it. How to
use it is in the [guide](https://glove.dterminal.net/foundry/docs/vault).

```ts
// foundry.application.ts
import { defineApplication, FileFoundryDataAdapter, FileVaultStore } from "glove-foundry";

export default defineApplication({
  name: "books",
  data: new FileFoundryDataAdapter({ file: "./.data/foundry.json" }),
  vault: {
    store: new FileVaultStore("./.data/vaults"),
    executor: { folder: "./.data/executor", keyService: true },
  },
  // Whose vault it is. The workspace, when this is left out.
  owner: (agent) => String(agent.context.customer),
});

// agents/bookkeeper/agent.ts
export default defineAgent({
  description: "Pays invoices",
  vault: true,
  // model, prompt, tools …
});
```

## Who holds what

| Process | Has | Never has |
| --- | --- | --- |
| A run | References, the names of items, the tools | A secret, a key, or a way to the vault. It asks the controller |
| Controller | The sealed vault, prompts, grants, the log | A secret in the clear, or a key that opens one |
| Executor | A value, for the moment it is used | The vault |
| The person's device, or the key service | Keys that open the vault | |

The executor is a process of its own that Foundry starts with the runtime and
closes last, so a tool whose handler it can't load shows at once. Give it a
folder that nothing else reads. With `keyService: true` it also opens the vault
for work the person allowed for good, when nobody is around. Without that, or a
`keyService` of its own, a person's device has to approve every use.

`executor` and `keyService` can also be functions that connect to processes
running elsewhere. `keyService` gets the executor's public key, and then an
executor on this machine may not have `keyService: true` as well.

## What a run asks for

A run writes its request into a private file, and the event that everybody can
see says only which operation it is:

| Operation | For |
| --- | --- |
| `list` | The items this agent may know of: names and where they can be used |
| `save` | Asking the person for a secret |
| `call` | Using one: a tool of yours, `glove_http_request`, or `glove_vault_sign` |
| `outcome` | How something ended that was allowed late |

The controller fills in what a run can't be trusted to say, from what it knows
of that run itself:

- **Whose vault:** `owner` of the application.
- **Which agent:** the instance, under the name `shownAs` gives it.
- **Which task:** the first link of the run's chain, so the tap, event, schedule
  or message that everything since came from. "Yes, for this task" covers all of
  that work, and ends when no run, delivery, approval or delegation of it is
  left.
- **Whether the owner began it:** the run says so, and the controller takes it
  back when anything from outside had a part. Then a standing yes doesn't count
  and the person is asked.

A child instance always asks. A reference inside a program the agent wrote for a
REPL is refused, because the program could pass it on.

## When the person takes long

A call waits `waitMs` (20 seconds, at most nine minutes), and then the agent is
told `release_pending` and goes on. The call itself goes on in the controller.
When the person decides, it is made, and the conversation gets a delivery:

| | |
| --- | --- |
| Delivery id | `vault:<id>` |
| `request.source.kind` | `"vault"` |
| What the journal keeps | That it ended, and how. Never what the call returned |
| What the agent reads | The whole outcome, which the run fetches when it takes the delivery |

A failed run is followed by another one that is told again. The controller
watches an owner's vault only while an agent of theirs waits for something, since
an application may have thousands of owners.

An approval of a use is not a Foundry approval. It isn't in
`client.approvals()`, and `resolveApproval` can't answer it: the yes has to come
from something that holds a key.

## Secrets typed on a terminal

A `secret` input needs `keepSecret` in the application's `terminals`. It gets
`saveInVault`, which seals the value for the key service and gives back a
reference:

```ts
terminals: {
  url,
  keepSecret: (_value, { saveInVault }) =>
    saveInVault({ title: "Shop login", origins: ["https://shop.example.com"] }),
},
```

The item has the kind `secret` and an id made from the request's key, so trying
again makes no second one. This needs a key service and an owner who has set the
vault up.

## The person's side

`runtime.vault(owner)` and `client.vault(owner)` are the owner's half of the
vault: items, what is asked for, `decide`, grants, devices and the log. An
application puts it behind its own sign-in, usually with `createVaultHandler`
from `glove-vault/http`, and the person's page uses `glove-vault/keyholder` for
everything that needs a key.

Over HTTP it is served only when the application has `requestAuthorization`:

| Answer | When |
| --- | --- |
| `403 no_access` | There is no `requestAuthorization`. Any program on the machine could read the log otherwise |
| `400 not_set_up` | The application has no vault |

`GET /v1/capabilities` says `protocols.vault: true` when both are there.

## Tools of your own

- **`vaultTool`** declares a tool whose handler runs in the executor. The handler
  is the path of a module, and Node loads it as it is, with no bundler and no
  `tsx`.
- **`markTool`** does the same for a tool that comes from somewhere else, such as
  an app's MCP server. Calls with a reference go to your handler. A tool of an
  app that the instance didn't install is left out, and the log says so.

A tool that a resolver picks while the definition runs has to be in `vault.tools`
of the application too, because the executor loads its tools once. The vault is
mounted before `configure`, so tools that `configure` adds can't be marked.

## In the event log

| Event | Says |
| --- | --- |
| `vault.undeliverable` | How something ended, and that its conversation is gone |
| `vault.failed` | A vault or the executor had an error |
| `agent.foundry.vault.tools.missing` | Marked tools that this agent doesn't have |

What was asked for, allowed, refused and used is in the vault's own log
(`runtime.vault(owner).log()`), which can only be added to.

Purging an agent deletes what it was allowed and declines what it asked for. The
items stay, because they are the person's.

## Agents with a browser

An agent signs in to a website with a tool that types the password into the page.
The vault's README has one to start from, in
[An agent with a browser](../../glove-vault/README.md#an-agent-with-a-browser).
Put the tool in `vault.tools` of the application, and give the browser
`hideWhile: "[data-vault]"`. The tool marks the page itself, so this also works
when the browser is used in a run's process and the tool runs in the executor's.

## What it doesn't protect against

The vault's README has
[the whole list](../../glove-vault/README.md#what-this-doesnt-protect-against).
Two matter most here. A program that runs as the same user can read the
executor's folder, and so can the agent's own shell: give the executor another
user with `identity`, or that agent no shell. And a server that somebody else
took over can use what was allowed for good.
