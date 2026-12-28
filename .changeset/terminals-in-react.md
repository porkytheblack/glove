---
"glove-react": minor
---

A chat shows the terminals of `glove-terminals` where the agent wrote them. The timeline has a new kind of entry, `terminal`, with a `draft` while the agent still writes it, and its `id` and `url` once it is open. It is there again after a reload, and what the agent wrote to describe it is never shown. `<Render>` shows its link, or whatever `renderTerminal` gives.

`glove-react/terminals` draws terminals with your own components. Say once what each part looks like, and plain elements stand in for the parts you leave out:

```tsx
import { createTerminalView } from "glove-react/terminals";

const Terminal = createTerminalView({
  Card: ({ terminal, children }) => <section className="card"><h3>{terminal.title}</h3>{children}</section>,
  Button: ({ button }) => <button className="btn" onClick={button.press} disabled={button.disabled}>{button.label}</button>,
});

<Render glove={glove} renderTerminal={({ entry }) => <Terminal url={entry.url} draft={entry.draft} />} />
```

It reads the terminal's data from its link, keeps it up to date, holds what people put in and sends their answer. `useTerminal({ url, draft })` gives all of that without the parts. It needs `glove-terminals`, an optional peer dependency.

`TimelineEntry` has one member more, so code that takes every entry but `tool` for text no longer compiles. Ask for the `kind` you mean, or leave out `terminal`.

`createEndpointModel` and `createRemoteModel` pass on that a `text_delta` holds reasoning (`reasoning: true`), so a reply reader in the browser doesn't take it for something the agent said.
