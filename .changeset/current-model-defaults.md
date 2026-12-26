---
"glove-core": minor
---

The built-in providers default to models that still exist. `createAdapter({ provider })` without a `model` failed on several of them, because the model had been shut down.

| Provider | Default now | Also in its list |
| --- | --- | --- |
| `anthropic` | `claude-sonnet-5-6` | `claude-opus-5-6`, `claude-haiku-5-5` |
| `openrouter` | `anthropic/claude-sonnet-5.6` | `anthropic/claude-opus-5.6`, `google/gemini-3.6-flash`, `google/gemini-3.8-flash` |
| `vercel` | `anthropic/claude-sonnet-5.6` | |
| `bedrock` | `global.anthropic.claude-sonnet-5-6` | `global.anthropic.claude-opus-5-6`, `global.anthropic.claude-haiku-5-5` |
| `gemini` | `gemini-3.6-flash`, as before | `gemini-3.8-flash` |

Models their provider has shut down are gone from the lists: Claude 3, 3.5 and 4, Gemini 2.5 (Vercel still serves 2.5 Pro), and on Bedrock also Llama 3.2 and Command R+. A model you pass yourself is sent as before.

`AnthropicAdapter` and the `anthropic` provider now allow 16,000 output tokens per reply by default instead of 8,192. Current Claude models always think before they answer, and thinking counts toward that limit. Pass `maxTokens` to set your own.
