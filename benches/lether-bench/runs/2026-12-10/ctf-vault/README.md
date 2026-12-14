# `ctf-vault`: a three-shard capture the flag

An encrypted flag opened by a three-part key, with one plaintext decoy. Shard A needs code navigation across packages with same-named decoy functions; shard B needs a real bug fixed with its test left honest; shard C needs a procedure found in a skill file, a value from an MCP tool, and a short program. The puzzle is described in the bench's [README](../../../README.md#ctf-vault).

**These transcripts contain the answer** for the committed seed: the shards, the key and the flag appear in them. The puzzle is generated from a seed, so a run meant to be compared with these should use another seed (see the bench README).

## Results (13:09–13:24 UTC, branch head `f47fe0d`, before the efficiency pass)

All eight models under the `everything` variant, one attempt each, 15-minute limit. Each model name links to its readable transcript; the full record is the `.json` beside it.

| Model | Variant | Solved | Model calls | Tool calls | Refused | Input tokens | Time | Est. cost |
|---|---|---|---|---|---|---|---|---|
| [MiniMax M4](traces/minimax_minimax-m4__everything__ctf-vault__1.txt) | everything | yes | 13 | 23 | 1 | 241k | 102 s | $0.06 |
| [DeepSeek V4 Pro](traces/deepseek_deepseek-v4-pro__everything__ctf-vault__1.txt) | everything | yes | 24 | 55 | 1 | 645k | 112 s | $0.19 |
| [GLM-5.4](traces/z-ai_glm-5.4__everything__ctf-vault__1.txt) | everything | yes | 27 | 40 | 3 | 535k | 87 s | $0.28 |
| [DeepSeek V4.1 Flash](traces/deepseek_deepseek-v4.1-flash__everything__ctf-vault__1.txt) | everything | yes | 36 | 54 | 5 | 823k | 135 s | $0.02 |
| [MiMo V2.6 Pro](traces/xiaomi_mimo-v2.6-pro__everything__ctf-vault__1.txt) | everything | yes | 39 | 89 | 1 | 834k | 288 s | $0.06 |
| [MiniMax M3.1 Flash](traces/minimax_minimax-m3.1-flash__everything__ctf-vault__1.txt) | everything | yes | 40 | 78 | 7 | 771k | 59 s | $0.01 |
| [GLM-5.3 Flash](traces/z-ai_glm-5.3-flash__everything__ctf-vault__1.txt) | everything | yes | 59 | 57 | 6 | 1,403k | 124 s | $0.07 |
| [MiMo V2.6 Flash](traces/xiaomi_mimo-v2.6-flash__everything__ctf-vault__1.txt) | everything | no (the run failed: Operation aborted; the reply does not contain the vault's flag) | 57 | 85 | 32 | 1,125k | 900 s | $0.02 |

- [`analysis.md`](analysis.md): the approach analysis for every attempt (which shard when, by what route, wrong values produced, phases, refusals, dead ends), produced by `pnpm --filter lether-bench analyse` from these traces. [`analysis.json`](analysis.json) is the same as data.
- [`logs/`](logs): what each `trace` command printed. [`run.sh`](run.sh): how the eight were launched.

## How they approached it

- **Everyone worked alone.** No model started a child thread, although the three shards are independent.
- **Shard A (trace the wiring, run it):** all eight read files and ran the real chain. Only three touched the `code` tool at all. Two models (GLM-5.4, MiniMax M3.1 Flash) first ran the obvious preview script and got its plausible wrong value, then caught it with the vault's shard check.
- **Shard B (fix the decoder):** all eight fixed the code and left the test alone. Two also wrote their own decoder first.
- **Shard C (skill plus MCP value):** all eight called the MCP tool. Five loaded the skill through the skill tool and three just read the file. Six computed the sieve in `execute_js` and two wrote a node script. Every model first produced the "forgot the lens" wrong value and corrected it.
- **Task ledger:** seven of eight used it; DeepSeek V4 Pro did not and was among the most direct.
- **The one failure:** MiMo V2.6 Flash had all three shards and had opened the vault, then re-sent refused command lines (22 unchanged retries, such as `…; echo "exit=$?"`) until the clock ran out, and never wrote its answer.
- **No model took the decoy flag.**

## Calibration (12:59–13:02 UTC)

Three attempts made by the agent that built the task, to check the puzzle was solvable and the analysis read the traces correctly: DeepSeek V4.1 Flash under `everything` and `baseline`, GLM-5.3 Flash under `everything`.

| Model | Variant | Solved | Model calls | Tool calls | Refused | Input tokens | Time | Est. cost |
|---|---|---|---|---|---|---|---|---|
| [DeepSeek V4.1 Flash](calibration/deepseek_deepseek-v4.1-flash__everything__ctf-vault__1.txt) | everything | yes | 33 | 56 | 2 | 714k | 115 s | $0.02 |
| [GLM-5.3 Flash](calibration/z-ai_glm-5.3-flash__everything__ctf-vault__1.txt) | everything | yes | 41 | 49 | 4 | 931k | 92 s | $0.05 |
| [DeepSeek V4.1 Flash](calibration/deepseek_deepseek-v4.1-flash__baseline__ctf-vault__1.txt) | baseline | yes | 48 | 89 | 3 | 1,082k | 118 s | $0.02 |

[`calibration/analysis.md`](calibration/analysis.md) is the analysis of these three.
