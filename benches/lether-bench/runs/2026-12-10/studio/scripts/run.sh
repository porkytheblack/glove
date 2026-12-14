#!/bin/bash
# usage: run.sh <out-subdir> <skills on|off> <tasks> <models...>
OUT=/tmp/claude-0/s/402791609580/scratchpad/studio/$1; SK=$2; TASKS=$3; shift 3
mkdir -p "$OUT"
cd /home/user/glove/benches/lether-bench
export NODE_USE_ENV_PROXY=1 OPENROUTER_API_KEY=proxy-injected NODE_NO_WARNINGS=1
for m in "$@"; do
  n=$(echo "$m" | tr '/' '_')
  ( pnpm --silent trace "$m" --tasks "$TASKS" --variants everything --skills "$SK" --out "$OUT" --timeout 2400 > "$OUT/$n.log" 2>&1; echo "exit $?" >> "$OUT/$n.log" ) &
done
wait
echo done
