#!/bin/bash
# usage: run.sh <variants>
OUT=/tmp/claude-0/s/402791609580/scratchpad/ctf-deep2
cd /home/user/glove/benches/lether-bench
export NODE_USE_ENV_PROXY=1 OPENROUTER_API_KEY=proxy-injected NODE_NO_WARNINGS=1
for m in xiaomi/mimo-v2.6-pro xiaomi/mimo-v2.6-flash z-ai/glm-5.4 z-ai/glm-5.3-flash deepseek/deepseek-v4-pro deepseek/deepseek-v4.1-flash minimax/minimax-m4 minimax/minimax-m3.1-flash; do
  n=$(echo "$m" | tr '/' '_')
  ( pnpm --silent trace "$m" --tasks ctf-deep --variants "$1" --out "$OUT/traces" --timeout 900 > "$OUT/$n.$1.log" 2>&1; echo "exit $?" >> "$OUT/$n.$1.log" ) &
done
wait
echo done
