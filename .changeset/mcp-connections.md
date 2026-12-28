---
"glove-mcp": minor
---

Six things about connections to MCP servers:

- `listTools()` reads every page of a server's tools. Only the first page was read before, so tools of servers with many were missing.
- Closing a connection ends its session at the server. Servers kept a session for every connection until then.
- A program that writes a lot to stderr no longer gets stuck. Nobody read what it wrote there, so it stood still as soon as the pipe was full. `connectMcp({ transport: { kind: "stdio", command, stderr } })` hands you the text, for example to say why a program didn't start.
- `connectMcp({ url, fetch })` takes a `fetch` of your own. Every request to the server goes through it, so each can be signed with a token that was renewed meanwhile, or be refused.
- The model hears everything that a tool's answer holds. When a server sent a text and a file with it, as GitHub's does, only the text reached the model. A picture or a sound that came alone reached it as its bytes in base64 and filled the context. Now embedded text files are read along, and of a picture, a sound or another file the model is told its kind and size. `renderData` still holds the whole content, now also when a tool failed: its `data` is `null` then, because the model reads the message already. `mcpToolResult(name, result)` does the same for calls that you make yourself.
- `callTool(name, args, { signal })` tells the server when nobody waits for the answer any more. A bridged tool passes on the signal of the agent's turn.
