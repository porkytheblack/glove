#!/bin/bash
# Runs the whole lether-bench suite (both variants) against each model, in parallel.
B=/tmp/claude-0/s/402791609580/scratchpad/bench/after
cd /home/user/glove/benches/lether-bench
export NODE_USE_ENV_PROXY=1 OPENROUTER_API_KEY=proxy-injected NODE_NO_WARNINGS=1
for m in "$@"; do
  n=$(echo "$m" | tr '/:' '__')
  ( timeout 2400 npx tsx src/cli.ts run --provider openrouter --model "$m" --variants baseline,full --timeout 420 --out "$B" --name "$n" > "$B/$n.log" 2>&1; echo "exit $?" >> "$B/$n.log" ) &
done
wait
