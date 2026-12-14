#!/bin/bash
# usage: run3.sh <out-subdir> <model>=<tasks> ...   (fixed build, from the main checkout; skills on, vision auto)
OUT=/tmp/claude-0/s/402791609580/scratchpad/studio/$1; shift
mkdir -p "$OUT"
cd /home/user/glove/benches/lether-bench
export NODE_USE_ENV_PROXY=1 OPENROUTER_API_KEY=proxy-injected NODE_NO_WARNINGS=1
for pair in "$@"; do
  m=${pair%%=*}; t=${pair#*=}
  n=$(echo "$m" | tr '/' '_')
  ( pnpm --silent trace "$m" --tasks "$t" --variants everything --skills on --vision auto --out "$OUT" --timeout 2400 > "$OUT/$n.log" 2>&1; echo "exit $?" >> "$OUT/$n.log" ) &
done
wait
echo done
