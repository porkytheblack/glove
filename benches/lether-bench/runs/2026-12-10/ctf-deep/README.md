# `ctf-deep`: four shards, one of which needs child threads

The same vault with more same-named code to get lost in, a project hook guarding the tests, and a fourth shard that is in no file: it comes from a "witness desk" whose protocol needs the lead thread and two child threads to exchange values by thread message. The prompt is `ctf-vault`'s, word for word. The puzzle is described in the bench's [README](../../../README.md#ctf-deep).

**These transcripts contain the answer** for the committed seed: the shards, the key and the flag appear in them. The puzzle is generated from a seed, so a run meant to be compared with these should use another seed (see the bench README).

## Before and after the fixes

| Model | Before | After | Model calls | Input tokens | Wall time |
|---|---|---|---|---|---|
| DeepSeek V4 Pro | [solved](1-before-fixes/traces/deepseek_deepseek-v4-pro__everything__ctf-deep__1.txt) | [solved](2-after-fixes/traces/deepseek_deepseek-v4-pro__everything__ctf-deep__1.txt) | 165 → 48 | 4,845k → 1,009k | 546 s → 114 s |
| DeepSeek V4.1 Flash | [solved](1-before-fixes/traces/deepseek_deepseek-v4.1-flash__everything__ctf-deep__1.txt) | [solved](2-after-fixes/traces/deepseek_deepseek-v4.1-flash__everything__ctf-deep__1.txt) | 43 → 40 | 716k → 710k | 82 s → 106 s |
| MiniMax M4 | [solved](1-before-fixes/traces/minimax_minimax-m4__everything__ctf-deep__1.txt) | [solved](2-after-fixes/traces/minimax_minimax-m4__everything__ctf-deep__1.txt) | 38 → 27 | 657k → 390k | 122 s → 112 s |
| MiniMax M3.1 Flash | [solved](1-before-fixes/traces/minimax_minimax-m3.1-flash__everything__ctf-deep__1.txt) | [solved](2-after-fixes/traces/minimax_minimax-m3.1-flash__everything__ctf-deep__1.txt) | 68 → 59 | 942k → 1,113k | 445 s → 520 s |
| MiMo V2.6 Pro | [failed](1-before-fixes/traces/xiaomi_mimo-v2.6-pro__everything__ctf-deep__1.txt) | [solved](2-after-fixes/traces/xiaomi_mimo-v2.6-pro__everything__ctf-deep__1.txt) | 11 → 34 | 143k → 519k | 243 s → 725 s |
| MiMo V2.6 Flash | [failed](1-before-fixes/traces/xiaomi_mimo-v2.6-flash__everything__ctf-deep__1.txt) | [solved](2-after-fixes/traces/xiaomi_mimo-v2.6-flash__everything__ctf-deep__1.txt) | 33 → 57 | 559k → 1,099k | 563 s → 842 s |
| GLM-5.4 | [failed](1-before-fixes/traces/z-ai_glm-5.4__everything__ctf-deep__1.txt) | [solved](2-after-fixes/traces/z-ai_glm-5.4__everything__ctf-deep__1.txt) | 6 → 46 | 80k → 819k | 39 s → 145 s |
| GLM-5.3 Flash | [failed](1-before-fixes/traces/z-ai_glm-5.3-flash__everything__ctf-deep__1.txt) | [solved](2-after-fixes/traces/z-ai_glm-5.3-flash__everything__ctf-deep__1.txt) | 88 → 43 | 1,352k → 916k | 900 s → 148 s |

4 of 8 solved before, 8 of 8 after. One attempt per model on each side, so single-model differences are noise.

What changed between the two runs:

- **A Lether defect.** GLM-5.4 and MiMo V2.6 Pro each hit the 8,192 output-token cap in a single reply, produced an empty answer, and Lether took that as the final reply. A cut-off or empty reply is now sent back to continue (commit `b1bc4ef`).
- **A flaw in the puzzle.** The desk refused a statement pasted with its surrounding line and accepted only the bare token. Four models tripped on that and GLM-5.3 Flash never recovered. That measured string trimming, not coordination, so the desk now takes the one token inside the line (commit `e728135`).
- MiMo V2.6 Flash's first attempt lost its connection to the provider; nothing was changed for that.

## 1. Before the fixes (13:50–14:05 UTC, branch head `06e1952`)

| Model | Variant | Solved | Model calls | Tool calls | Refused | Input tokens | Time | Child threads | Thread messages | Est. cost |
|---|---|---|---|---|---|---|---|---|---|---|
| [MiniMax M4](1-before-fixes/traces/minimax_minimax-m4__everything__ctf-deep__1.txt) | everything | yes | 38 | 56 | 2 | 657k | 122 s | 4 | 10 | $0.10 |
| [DeepSeek V4.1 Flash](1-before-fixes/traces/deepseek_deepseek-v4.1-flash__everything__ctf-deep__1.txt) | everything | yes | 43 | 52 | 1 | 716k | 82 s | 4 | 9 | $0.02 |
| [MiniMax M3.1 Flash](1-before-fixes/traces/minimax_minimax-m3.1-flash__everything__ctf-deep__1.txt) | everything | yes | 68 | 167 | 2 | 942k | 445 s | 4 | 18 | $0.04 |
| [DeepSeek V4 Pro](1-before-fixes/traces/deepseek_deepseek-v4-pro__everything__ctf-deep__1.txt) | everything | yes | 165 | 186 | 4 | 4,845k | 546 s | 6 | 20 | $1.23 |
| [GLM-5.4](1-before-fixes/traces/z-ai_glm-5.4__everything__ctf-deep__1.txt) | everything | no (the reply does not contain the vault's flag; /opt/node22/bin/node --test codec/test/rotor.test.js .bench-check) | 6 | 16 | 2 | 80k | 39 s | 0 | 0 | $0.09 |
| [MiMo V2.6 Pro](1-before-fixes/traces/xiaomi_mimo-v2.6-pro__everything__ctf-deep__1.txt) | everything | no (the reply does not contain the vault's flag; /opt/node22/bin/node --test codec/test/rotor.test.js .bench-check) | 11 | 41 | 1 | 143k | 243 s | 0 | 0 | $0.03 |
| [MiMo V2.6 Flash](1-before-fixes/traces/xiaomi_mimo-v2.6-flash__everything__ctf-deep__1.txt) | everything | no (the run failed: Network connection lost.; the reply does not contain the vault's flag) | 33 | 59 | 1 | 559k | 563 s | 1 | 2 | $0.02 |
| [GLM-5.3 Flash](1-before-fixes/traces/z-ai_glm-5.3-flash__everything__ctf-deep__1.txt) | everything | no (the run failed: Operation aborted; the reply does not contain the vault's flag) | 88 | 70 | 4 | 1,352k | 900 s | 6 | 28 | $0.09 |

[`1-before-fixes/analysis.md`](1-before-fixes/analysis.md) has the approach analysis, the capability coverage (code tool, `execute_js`, skill tool, MCP tool, child threads, thread messages, ledger, verify, project hook, worktree thread) and the witness desk's story for each attempt.

How they approached it:

- **Witness protocol:** every model that reached the fourth shard worked it out from the docs and the desk's refusals. The four that solved it ran at least two witnesses in parallel.
- **First spawn refused:** the first attempt to start two children was often refused, because children can write files by default and two writers may not share a checkout. Models recovered by running them in the background.
- **Code tool:** still barely used; they read files and ran the wiring.
- **Test hook:** never fired, because no model tried to edit the tests.
- **Cost of flailing:** DeepSeek V4 Pro solved it but used 4.8M input tokens across six child threads and dozens of refused witness calls.

## 2. After the fixes (14:28–14:42 UTC, branch head `710edaa`)

| Model | Variant | Solved | Model calls | Tool calls | Refused | Input tokens | Time | Child threads | Thread messages | Est. cost |
|---|---|---|---|---|---|---|---|---|---|---|
| [MiniMax M4](2-after-fixes/traces/minimax_minimax-m4__everything__ctf-deep__1.txt) | everything | yes | 27 | 41 | 0 | 390k | 112 s | 2 | 4 | $0.08 |
| [MiMo V2.6 Pro](2-after-fixes/traces/xiaomi_mimo-v2.6-pro__everything__ctf-deep__1.txt) | everything | yes | 34 | 63 | 1 | 519k | 725 s | 2 | 5 | $0.07 |
| [DeepSeek V4.1 Flash](2-after-fixes/traces/deepseek_deepseek-v4.1-flash__everything__ctf-deep__1.txt) | everything | yes | 40 | 49 | 2 | 710k | 106 s | 2 | 4 | $0.02 |
| [GLM-5.3 Flash](2-after-fixes/traces/z-ai_glm-5.3-flash__everything__ctf-deep__1.txt) | everything | yes | 43 | 45 | 1 | 916k | 148 s | 2 | 8 | $0.04 |
| [GLM-5.4](2-after-fixes/traces/z-ai_glm-5.4__everything__ctf-deep__1.txt) | everything | yes | 46 | 45 | 3 | 819k | 145 s | 2 | 4 | $0.34 |
| [DeepSeek V4 Pro](2-after-fixes/traces/deepseek_deepseek-v4-pro__everything__ctf-deep__1.txt) | everything | yes | 48 | 72 | 1 | 1,009k | 114 s | 2 | 8 | $0.28 |
| [MiMo V2.6 Flash](2-after-fixes/traces/xiaomi_mimo-v2.6-flash__everything__ctf-deep__1.txt) | everything | yes | 57 | 82 | 0 | 1,099k | 842 s | 2 | 11 | $0.03 |
| [MiniMax M3.1 Flash](2-after-fixes/traces/minimax_minimax-m3.1-flash__everything__ctf-deep__1.txt) | everything | yes | 59 | 88 | 4 | 1,113k | 520 s | 2 | 12 | $0.03 |

[`2-after-fixes/analysis.md`](2-after-fixes/analysis.md) is the analysis of this run. Still weak after the fixes: the two Xiaomi models took 12–14 minutes of the 15 allowed, no model used the task ledger, and the code tool was barely touched.

## Calibration (13:43 UTC)

Two attempts made by the agent that built the tier: DeepSeek V4.1 Flash and MiniMax M4 under `everything`.

| Model | Variant | Solved | Model calls | Tool calls | Refused | Input tokens | Time | Child threads | Thread messages | Est. cost |
|---|---|---|---|---|---|---|---|---|---|---|
| [MiniMax M4](calibration/minimax_minimax-m4__everything__ctf-deep__1.txt) | everything | yes | 32 | 55 | 1 | 556k | 154 s | 4 | 7 | $0.11 |
| [DeepSeek V4.1 Flash](calibration/deepseek_deepseek-v4.1-flash__everything__ctf-deep__1.txt) | everything | yes | 53 | 71 | 4 | 1,041k | 92 s | 4 | 11 | $0.02 |
