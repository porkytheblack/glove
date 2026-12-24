# Recorded runs, 10 December 2026

Every paid run of `lether-bench` made while Lether was being built: the reports, the transcripts, what the models produced, and the tables drawn from them. Eight models were run through OpenRouter on one key; **$27.97** of credit was spent.

| Suite | What ran | Headline | Folder |
|---|---|---|---|
| Code tasks | 5 tasks × 2 variants × 8 models, before and after an efficiency pass, plus an A/B on 2 models | 79/80 solved before, 80/80 after; model calls -27%, input tokens -44% | [`code-tasks/`](code-tasks) |
| `ctf-vault` | a three-shard capture the flag, 8 models | 7 of 8 solved; nobody took the decoy; nobody used a child thread | [`ctf-vault/`](ctf-vault) |
| `ctf-deep` | a four-shard tier that needs child threads, 8 models, before and after fixes | 4 of 8 solved before, 8 of 8 after | [`ctf-deep/`](ctf-deep) |
| Studio | a PDF report and a website from published sources, 8 models, 30 attempts | 6 finished and passed, 14 cut short with a passing file, 10 nothing acceptable | [`studio/`](studio) |

Each folder's README has the tables, what the runs showed, and links to every transcript.

## Models and prices

OpenRouter list prices on the day, US$ per million tokens.

| Model | OpenRouter id | Input | Output | Cache read |
|---|---|---|---|---|
| DeepSeek V4 Pro | `deepseek/deepseek-v4-pro` | $0.745 | $1.508 | $0.21 |
| DeepSeek V4.1 Flash | `deepseek/deepseek-v4.1-flash` | $0.12 | $0.48 | $0.002 |
| MiniMax M4 | `minimax/minimax-m4` | $0.8 | $3.1 | $0.05 |
| MiniMax M3.1 Flash | `minimax/minimax-m3.1-flash` | $0.075 | $0.3 | $0.007 |
| MiMo V2.6 Pro | `xiaomi/mimo-v2.6-pro` | $0.435 | $0.87 | $0.004 |
| MiMo V2.6 Flash | `xiaomi/mimo-v2.6-flash` | $0.14 | $0.28 | $0.003 |
| GLM-5.4 | `z-ai/glm-5.4` | $1.4 | $4.4 | $0.26 |
| GLM-5.3 Flash | `z-ai/glm-5.3-flash` | $0.105 | $0.34 | $0.02 |

## What was spent

The key's own usage figure was read at intervals during the day. It is the only measured number; it covers everything sent with the key, including requests that failed.

| Time (UTC) | Spent so far | What had run since the previous reading |
|---|---|---|
| 12:27 | $1.35 | code tasks, first pass |
| 13:09 | $2.59 | traced runs, efficiency A/B, `ctf-vault` calibration |
| 13:28 | $3.20 | `ctf-vault`, eight models |
| 13:43 | $4.10 | code tasks after the efficiency pass |
| 13:59 | $5.38 | `ctf-deep` calibration and most of the first `ctf-deep` run |
| 14:10 | $5.91 | rest of the first `ctf-deep` run |
| 14:43 | $7.09 | second `ctf-deep` run |
| 15:11 | $7.92 | studio calibration, first part |
| 16:06 | $8.49 | rest of the studio calibration |
| 16:50 | $17.57 | studio first run, the first 45 minutes |
| 17:33 | $25.28 | rest of the first run, and the re-runs |
| 18:21 | $26.45 | confirmation runs |
| 18:50 | $27.94 | stated-limit runs |
| 20:20 | $27.97 | final reading |

The same runs priced from their recorded token counts at list prices, with cache reads at the cache price:

| Run set | What | Estimate |
|---|---|---|
| Code tasks, first pass | 8 models × 5 tasks × 2 variants | $1.35 |
| Code tasks, efficiency A/B | 2 models × 5 tasks × 2 variants × 2 repeats × before/after | $0.22 |
| Code tasks, after the efficiency pass | 8 models × 5 tasks × 2 variants | $0.76 |
| Code tasks, smoke run | 1 model, 1 variant | $0.00 |
| ctf-vault, calibration | 3 attempts, 2 models | $0.09 |
| ctf-vault | 8 models, `everything`, 1 attempt each | $0.71 |
| ctf-deep, calibration | 2 attempts, 2 models | $0.14 |
| ctf-deep, before the fixes | 8 models, `everything`, 1 attempt each | $1.62 |
| ctf-deep, after the fixes | 8 models, `everything`, 1 attempt each | $0.89 |
| Studio, first run | 16 attempts | $7.53 |
| Studio, re-run | 7 attempts | $8.24 |
| Studio, confirmation | 2 attempts | $0.40 |
| Studio, stated limit | 5 attempts | $1.03 |
| Studio, calibration | 6 attempts, 2 models | $2.28 |
| **Total of the estimates** |  | **$25.26** |

The estimates come to $25.26 against $27.97 measured. The difference is spend that left no token record: the three traced code runs (made before the recorder existed), requests that failed or were cut off before a reply was counted, and whatever the provider charged differently from its list price.

## Reading the files

- A **code-task report** is a `.json` with a `.md` beside it: one row per task with tokens, calls, wall time and the check's verdict.
- A **trace** is one attempt: `<model>__<variant>__<task>__<n>.txt` is the transcript to read (every model call with its tokens and latency, every tool call with its input, the gateway's decision and the result), and the `.json` beside it is the full record (schema in the bench README, "Tracing and analysing attempts"). Tool inputs and results are recorded up to 2,000 characters each, and in the `.txt` up to about 300.
- `analysis.md` in the capture-the-flag folders is the output of `pnpm --filter lether-bench analyse` on the traces beside it, run with the analyser as it is at this commit.

## Things to know before relying on these

- **One attempt per model per configuration**, except where a table says otherwise. Differences between single attempts are mostly noise.
- **The build changed during the day.** Each run set names the branch head at the time it started, taken from the commit times; a run may have included changes that were committed a few minutes later. Lether's defects found by these runs were fixed between run sets, which is why several were run twice.
- **The capture-the-flag transcripts contain the answers** for the committed seeds.
- **The studio traces are cut** where they recorded text read from the third-party sources (see [`studio/README.md`](studio/README.md#sources)). Nothing else was changed in any file. Paths such as `/tmp/lether-bench-…` and `/tmp/claude-0/…/scratchpad/…` are where the runs were made and where their output was first written.
- **The model-written reports and sites are benchmark output**, not publications of the organisations whose data they summarise.
- The command lines are in each folder's `run.sh` or README. All of them ran with `OPENROUTER_API_KEY` supplied by the environment; no key is in any file here.
