---
"glove-mcp": patch
---

`bridgeMcpTool` takes any `McpToolCaller` (a namespace and `callTool`) instead of a full `McpServerConnection`, so a stand-in that forwards calls to a connection held in another process can be bridged without a fake SDK client. Existing callers are unaffected.
