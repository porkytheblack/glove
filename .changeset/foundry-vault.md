---
"glove-foundry": minor
---

Foundry keeps a vault for everybody its agents work for, with `glove-vault`. Give `defineApplication` `vault: { store: new FileVaultStore(folder), executor: { folder } }` and an agent `vault: true`. The agent sees what the person saved by name only, asks them for what is missing, and uses a secret in a web request or in a tool of yours (`vault: { tools }`). No run ever holds the value. When the person takes long, the agent goes on with other work, and its conversation is told what became of it, after a restart too.

`runtime.vault(owner)` is that person's side: what they saved, what they are asked, and their answers. `client.vault(owner)` has the same over HTTP, for an application that has `requestAuthorization`. Without it Foundry serves no vault, because any program on the machine could say yes in the person's name.

What a person allows for good covers the work they started, and their own schedules. They are asked again as soon as anybody else had a part in it: an event, a message on a channel, an agent that works for somebody else, or a schedule that one of these set up or changed.

What somebody types into a `secret` input of a terminal can go there too: `terminals: { url, keepSecret: (_value, { saveInVault }) => saveInVault({ title: "Airline", origins: ["https://api.airline.example"] }) }`. The agent hears that it was given, with a reference it can use.

Whose vault it is follows from `owner` on the application, and the name people read when they are asked from `shownAs`.
