---
"glove-terminals": minor
---

`glove-terminals` is a new package: screens an agent describes as plain data, such as options to choose from, a form, a list or a map, which people answer with a tap in your app, in a chat app or in a browser. `mountTerminals(glove, { store, link })` lets the agent write them inside its replies or open them with a tool, and gives it the answer in a turn of its own, once, even when the answer comes days later or a process stopped in between. `createTerminalHandler({ terminals, access })` serves the links: the web page, the terminal as data, answers, live changes and files. A button can call one of the agent's tools, with the person's tap as its permission, or change a record of `glove-caches`, and open terminals follow the records they show. An answer from anybody but the person the agent works for permits nothing. Four templates come with it, and `FileTerminalStore` keeps terminals in files. The protocol is in `docs/terminals.md`.
