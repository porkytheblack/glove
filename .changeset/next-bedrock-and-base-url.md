---
"glove-next": patch
---

`createChatHandler({ provider: "bedrock" })` now throws a clear error. It never reached Amazon Bedrock: it sent the request to OpenAI's address, with your AWS access key id as the API key. Run the agent on your server with glove-core's `BedrockAdapter` instead. The Anthropic handler now uses the `baseURL` you give it, which it ignored before.
