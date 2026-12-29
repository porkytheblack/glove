---
"glove-claude-agent": minor
---

New package: `ClaudeAgentAdapter` runs a Glove agent on the Claude Agent SDK. Claude Code runs the agent loop and calls Glove's tools through an in-process MCP server; Glove's executor, permissions, events and store work as usual.
