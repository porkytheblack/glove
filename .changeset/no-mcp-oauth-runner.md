---
"glove-mcp": major
---

`runMcpOAuth` is gone, with its types `RunMcpOAuthOptions`, `RunMcpOAuthResult`, `PreRegisteredClient` and `McpOAuthVerify`. It wasn't safe with a server you don't trust:

- It opened the sign-in page with a shell command that had the page's address in it. The address comes from the MCP server, so a server could put commands of its own there, and your computer ran them.
- It read the `state` that came back from the sign-in, but never compared it with the one it had sent. Any page in your browser could end the sign-in with a code of its own, and leave you connected to somebody else's account.

Stop using it in earlier versions too. The MCP SDK's `auth()` runs the same flow, and `McpOAuthProvider`, `buildClientMetadata`, `FsOAuthStore` and `MemoryOAuthStore` stay and work with it: `glove-mcp`'s README shows the two steps for a web app, and `examples/mcp-cli/lib/sign-in.ts` how a command-line tool waits for the answer. Tokens that are already in a store keep working.
