# Code tasks

Five small coding tasks (`bugfix-median`, `refactor-rename`, `feature-workspace`, `question-references`, `false-green-skip`), each with an independent check, run under two variants: `baseline` (core tools) and `full` (plus the code index and `execute_js`). The tasks and the metrics are described in the bench's [README](../../../README.md). One run per model per variant, so small differences between models are noise.

Each model has three files in a folder: `.json` (the suite report, every task with its tokens, calls, wall time and check result), `.md` (the same as a table) and `.log` (what the command printed).

## 1. First pass, before any fixes (12:15–12:26 UTC, branch head `05579c1`)

| Model | Solved (baseline, full) | Model calls | Input tokens | Cache-read share | Wall time | Est. cost |
|---|---|---|---|---|---|---|
| [DeepSeek V4 Pro](1-first-pass/deepseek_deepseek-v4-pro.md) | 5/5, 5/5 | 36 / 31 | 284k / 277k | 85% / 71% | 116 s / 94 s | $0.21 |
| [DeepSeek V4.1 Flash](1-first-pass/deepseek_deepseek-v4.1-flash.md) | 5/5, 5/5 | 47 / 45 | 380k / 445k | 80% / 79% | 52 s / 51 s | $0.03 |
| [MiniMax M4](1-first-pass/minimax_minimax-m4.md) | 5/5, 5/5 | 43 / 41 | 380k / 427k | 92% / 87% | 158 s / 277 s | $0.22 |
| [MiniMax M3.1 Flash](1-first-pass/minimax_minimax-m3.1-flash.md) | 5/5, 5/5 | 65 / 64 | 575k / 664k | 84% / 87% | 152 s / 184 s | $0.03 |
| [MiMo V2.6 Pro](1-first-pass/xiaomi_mimo-v2.6-pro.md) | 5/5, 5/5 | 34 / 33 | 283k / 369k | 72% / 81% | 422 s / 241 s | $0.09 |
| [MiMo V2.6 Flash](1-first-pass/xiaomi_mimo-v2.6-flash.md) | 5/5, 5/5 | 29 / 26 | 206k / 210k | 70% / 75% | 173 s / 205 s | $0.02 |
| [GLM-5.4](1-first-pass/z-ai_glm-5.4.md) | 5/5, 4/5 | 42 / 50 | 318k / 486k | 59% / 74% | 146 s / 118 s | $0.71 |
| [GLM-5.3 Flash](1-first-pass/z-ai_glm-5.3-flash.md) | 5/5, 5/5 | 47 / 29 | 378k / 232k | 51% / 46% | 63 s / 46 s | $0.04 |

79 of 80 solved. The miss is GLM-5.4 under `full` on the rename task: it left the old function name in a test file; Lether's completion gate passed it and the independent check caught it.

Launched with [`1-first-pass/run.sh`](1-first-pass/run.sh): `tsx src/cli.ts run --provider openrouter --model <model> --variants baseline,full --timeout 420`.

## 2. Traced runs (12:27–12:33 UTC)

Three models were run again with every model call and tool call written out, to see where calls were being wasted: [`trace-deepseek-flash.txt`](2-traced-runs/trace-deepseek-flash.txt), [`trace-glm.txt`](2-traced-runs/trace-glm.txt) (GLM-5.4) and [`trace-minimax.txt`](2-traced-runs/trace-minimax.txt) (MiniMax M4). These were made with the first trace script, before the recorder existed, so they have no JSON beside them and their token counts are not in the cost estimate below. [`system-full.txt`](2-traced-runs/system-full.txt) is the system prompt Lether sent under `full` at the time. [`smoke.md`](2-traced-runs/smoke.md) is the one-model smoke run made before the first pass.

What the traces showed: about a quarter of tool calls were refused or failed, each costing a model round trip. `node --test 2>&1 | tail -40` was refused although `node --test` was allowed; read-only commands (`ls`, `git status`, `grep -rn`) needed approval; models wrote `1` for task `T1` and got an error; and separate calls to start, verify and complete each task were pure ceremony.

## 3. Efficiency A/B (12:42–13:09 UTC)

The agent that made the efficiency changes ran two models twice each on the tree before its changes and on the tree after them (its own worktree; the changes became commit `12d396b`).

| Run | Model | Solved | Model calls | Tool calls | Refused | Input tokens | Wall time | Est. cost |
|---|---|---|---|---|---|---|---|---|
| [after-deepseek-r1](3-efficiency-a-b/after-deepseek-r1.md) | DeepSeek V4.1 Flash | 10/10 | 52 | 57 | 0 | 332k | 67 s | $0.02 |
| [after-deepseek-r2](3-efficiency-a-b/after-deepseek-r2.md) | DeepSeek V4.1 Flash | 10/10 | 59 | 68 | 2 | 412k | 85 s | $0.02 |
| [after-glm-r1](3-efficiency-a-b/after-glm-r1.md) | GLM-5.3 Flash | 10/10 | 57 | 62 | 1 | 355k | 92 s | $0.03 |
| [after-glm-r2](3-efficiency-a-b/after-glm-r2.md) | GLM-5.3 Flash | 10/10 | 51 | 53 | 1 | 310k | 120 s | $0.03 |
| [before-deepseek-r1](3-efficiency-a-b/before-deepseek-r1.md) | DeepSeek V4.1 Flash | 10/10 | 107 | 118 | 11 | 961k | 136 s | $0.03 |
| [before-deepseek-r2](3-efficiency-a-b/before-deepseek-r2.md) | DeepSeek V4.1 Flash | 10/10 | 95 | 112 | 10 | 853k | 136 s | $0.03 |
| [before-glm-r1](3-efficiency-a-b/before-glm-r1.md) | GLM-5.3 Flash | 10/10 | 85 | 90 | 3 | 700k | 111 s | $0.04 |
| [before-glm-r2](3-efficiency-a-b/before-glm-r2.md) | GLM-5.3 Flash | 10/10 | 71 | 76 | 3 | 542k | 112 s | $0.03 |

## 4. After the efficiency pass (13:29–13:36 UTC, branch head `12d396b`)

| Model | Solved (baseline, full) | Model calls | Input tokens | Cache-read share | Wall time | Est. cost |
|---|---|---|---|---|---|---|
| [DeepSeek V4 Pro](4-after-efficiency-pass/deepseek_deepseek-v4-pro.md) | 5/5, 5/5 | 36 / 30 | 230k / 230k | 83% / 78% | 145 s / 53 s | $0.17 |
| [DeepSeek V4.1 Flash](4-after-efficiency-pass/deepseek_deepseek-v4.1-flash.md) | 5/5, 5/5 | 31 / 26 | 179k / 195k | 82% / 68% | 46 s / 36 s | $0.02 |
| [MiniMax M4](4-after-efficiency-pass/minimax_minimax-m4.md) | 5/5, 5/5 | 27 / 30 | 160k / 238k | 89% / 82% | 82 s / 83 s | $0.10 |
| [MiniMax M3.1 Flash](4-after-efficiency-pass/minimax_minimax-m3.1-flash.md) | 5/5, 5/5 | 45 / 34 | 315k / 264k | 82% / 74% | 126 s / 60 s | $0.02 |
| [MiMo V2.6 Pro](4-after-efficiency-pass/xiaomi_mimo-v2.6-pro.md) | 5/5, 5/5 | 29 / 28 | 181k / 202k | 69% / 73% | 167 s / 178 s | $0.06 |
| [MiMo V2.6 Flash](4-after-efficiency-pass/xiaomi_mimo-v2.6-flash.md) | 5/5, 5/5 | 29 / 28 | 178k / 202k | 70% / 69% | 212 s / 315 s | $0.02 |
| [GLM-5.4](4-after-efficiency-pass/z-ai_glm-5.4.md) | 5/5, 5/5 | 25 / 31 | 140k / 229k | 59% / 64% | 51 s / 57 s | $0.35 |
| [GLM-5.3 Flash](4-after-efficiency-pass/z-ai_glm-5.3-flash.md) | 5/5, 5/5 | 30 / 27 | 178k / 186k | 72% / 48% | 50 s / 39 s | $0.02 |

Before and after, all eight models, both variants (one run each side):

|  | First pass | After | Change |
|---|---|---|---|
| Tasks solved | 79/80 | 80/80 | +1 |
| Model calls | 662 | 486 | -27% |
| Tool calls | 835 | 646 | -23% |
| Refused calls | 60 | 16 | -73% |
| Input tokens | 5.91M | 3.31M | -44% |
| Wall time | 2,499 s | 1,700 s | -32% |
| Est. cost | $1.35 | $0.76 | -44% |

What changed between the two: read-only shell commands are decided as the reads they are; output plumbing such as `2>&1 | tail -40` no longer defeats an allow rule; refusals say what caused them; the task tool accepts the forms models send; Lether runs stale checks itself on completion; and the prompt and tool definitions are about a fifth shorter. Because this widened what runs without approval, the permission code was then put through a security review (its fixes are in the pull request).

## Scripted runs (no model, no cost)

[`scripted/`](scripted) holds two runs of the suite with the bench's reference solvers. They are labelled "scripted (not a model measurement)" and say nothing about any model; they are here because they were the first check that the harness worked.
