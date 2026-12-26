---
"glove-react": minor
---

A chat shows the terminals of `glove-terminals` where the agent wrote them. The timeline has a new kind of entry, `terminal`, with a `draft` while the agent still writes it, and its `id` and `url` once it is open. It is there again after a reload, and what the agent wrote to describe it is never shown. `<Render>` shows its link, or whatever `renderTerminal` gives:

```tsx
<Render glove={glove} renderTerminal={({ entry }) => entry.url ? <iframe src={entry.url} title="Terminal" /> : null} />
```

`TimelineEntry` has one member more, so code that takes every entry but `tool` for text no longer compiles. Ask for the `kind` you mean, or leave out `terminal`.

`createEndpointModel` and `createRemoteModel` pass on that a `text_delta` holds reasoning (`reasoning: true`), so a reply reader in the browser doesn't take it for something the agent said.
