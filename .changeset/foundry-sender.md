---
"glove-foundry": minor
---

An application can say who wrote to an agent, in the same ids as `owner`. `sender` on `defineApplication` does it for what comes in by a route: `sender: async ({ event }) => (await users.byPhone(event.from))?.id`. `send(agentId, conversationId, message, { sender })` does it for a message in your own app, and so do `steer`, `POST /v1/runs` and the endpoints that speak OpenAI's API.

When it is the person the agent works for, it is their word wherever they wrote it. It reaches the agent as theirs and not as an event from outside, it can answer their terminals, and what they allowed for good covers it. A message from anybody else permits nothing in their name. Nothing changes for an application that says nothing: messages in its own chat are the owner's, and what comes in by a route is from outside.
