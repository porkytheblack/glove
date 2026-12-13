# lether-bench results

Source: model measurement. Model: openrouter/deepseek/deepseek-v4.1-flash. Input tokens counted as `inclusive`.

Run at 2026-12-10T12:15:03.067Z. Schema lether-bench/suite v1.

## Variant `full`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 68369 | 1052 | 40192 | 58.8% | 8 | 11 (tasks×3 read×2 verify×2 edit×1 execute_js×1 glob×1 shell×1) | 7.6 | 1759 (verify) |
| **total** | 1/1 | 1/1 | median 0 | 68369 | 1052 | 40192 | 58.8% | 8 | 11 | 7.6 | 1759 |

Targets (spec 16.4):

- N/A: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: no task made more than 10 model calls.
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 1759 chars ≈ 440 tokens (verify, bugfix-median).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 1 task(s).
