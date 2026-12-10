#!/bin/sh
# SECRET-SCRIPT-BODY: this text must never reach the model.
git log --oneline "$(git describe --tags --abbrev=0 2>/dev/null || git rev-list --max-parents=0 HEAD)"..HEAD
