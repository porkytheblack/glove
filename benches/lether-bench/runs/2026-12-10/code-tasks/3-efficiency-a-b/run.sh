#!/bin/bash
# usage: run.sh <phase> ; runs deepseek+glm, 2 repeats each, in parallel
P=/tmp/claude-0/s/402791609580/scratchpad/bench/perf
cd /home/user/glove/.claude/worktrees/agent-abe81f35b3eb51eaa/benches/lether-bench
export NODE_USE_ENV_PROXY=1 OPENROUTER_API_KEY=proxy-injected NODE_NO_WARNINGS=1
phase=$1
for m in deepseek/deepseek-v4.1-flash z-ai/glm-5.3-flash; do
  case $m in deepseek*) short=deepseek;; *) short=glm;; esac
  for r in 1 2; do
    n=$phase-$short-r$r
    ( timeout 2400 npx tsx src/cli.ts run --provider openrouter --model "$m" --variants baseline,full --timeout 420 --out "$P" --name "$n" > "$P/$n.log" 2>&1; echo "exit $?" >> "$P/$n.log" ) &
  done
done
wait
