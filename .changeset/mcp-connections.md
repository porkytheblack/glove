---
"glove-mcp": minor
---

Four things about connections to MCP servers:

- `listTools()` reads every page of a server's tools. Only the first page was read before, so tools of servers with many were missing.
- Closing a connection ends its session at the server. Servers kept a session for every connection until then.
- A program that writes a lot to stderr no longer gets stuck. Nobody read what it wrote there, so it stood still as soon as the pipe was full. `connectMcp({ transport: { kind: "stdio", command, stderr } })` hands you the text, for example to say why a program didn't start.
- `connectMcp({ url, fetch })` takes a `fetch` of your own. Every request to the server goes through it, so each can be signed with a token that was renewed meanwhile, or be refused.
