---
description: Prepare a release of the given version
argument-hint: <version> [notes]
allowed-tools: Bash(git tag:*), Bash(git log:*)
model: claude-3-5-haiku-20241022
---

Prepare release $1 of this project.

Recent commits:
!`git log --oneline -5`

Notes from the user: $2

Run ${CLAUDE_PLUGIN_ROOT}/scripts/format.sh after editing.
