---
name: changelog
description: >-
  Write a changelog entry in Keep a Changelog format from the commits since
  the last tag. Use when preparing a release or when asked what changed.
license: MIT
allowed-tools: Bash(git log:*) Read
metadata:
  owner: release-team
  version: "2"
---

# Changelog

1. Collect the commits: run `scripts/collect.sh` from this skill's directory.
2. Group them as described in references/format.md.
3. Current branch: !`git branch --show-current`

The skill lives in ${CLAUDE_SKILL_DIR}.
