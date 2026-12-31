---
"glove-voice-s2s": minor
"glove-foundry": minor
---

GPT-Live can leave the thinking to the agent's own model. It only talks, and until now a model at OpenAI thought for it. With `delegation: "client"` and a `textModel`, each request it hands over runs a turn of the agent's own loop, with its tools, guards, approvals, memory and store, and GPT-Live tells the caller the reply:

```ts
s2sDrivenModel({
  provider: "openai-live",
  delegation: "client",
  textModel: createAdapter({ provider: "anthropic" }),
})
```

It works in `RealtimeAgent` and in `voiceCall`. What both sides say is saved to the agent's store, where its model reads the request; what is said while a turn runs is saved after it. Requests that come in meanwhile share the next turn. A turn that is running at hang-up is finished: `RealtimeAgent` has `settled()` to wait for it and `cancelDelegations()` to give up on it, and `voiceCall` does the first when a call ends and the second when the run is cancelled.

GPT-Live is told what the agent can do: its tools by the first line of their descriptions, and its subagents, Foundry delegates and skills by name. With goals, forms, facts or memory mounted it is also told to hand over each answer, since they only learn what is handed over.

`textModel` works with every provider, and also serves the agent's text turns. The default is unchanged: `delegation: "responses"`.

Long updates to GPT-Live are now cut between words.
