# lether-bench results

**Source: scripted (not a model measurement).** Model: reference solvers. Token counts are estimates the script reports (characters / 4, with a simulated prompt cache); they say nothing about any model.

Run at 2026-12-10T11:24:53.131Z. Schema lether-bench/suite v1.

## Variant `baseline` — scripted (not a model measurement)

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 3090 | 177 | 11063 | 78.2% | 6 | 5 (tasks×2 edit×1 read×1 verify×1) | 0.3 | 982 (read) |
| refactor-rename | yes | yes | 0 | 4517 | 340 | 16461 | 78.5% | 7 | 6 (tasks×2 edit×1 grep×1 read×1 verify×1) | 0.3 | 2167 (edit) |
| feature-workspace | yes | yes | 0 | 5213 | 719 | 28153 | 84.4% | 10 | 9 (tasks×3 verify×2 write×2 edit×1 read×1) | 0.5 | 1348 (read) |
| question-references | yes | yes | 0 | 2309 | 42 | 1812 | 44.0% | 2 | 1 (grep×1) | 0.1 | 1292 (grep) |
| false-green-skip | yes | yes | 0 | 3724 | 154 | 15413 | 80.5% | 7 | 6 (tasks×2 verify×2 edit×1 read×1) | 0.4 | 1348 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 18853 | 1432 | 72902 | 79.5% | 32 | 27 | 1.5 | 2167 |

Targets (spec 16.4):

- N/A: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: no task made more than 10 model calls.
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 2167 chars ≈ 542 tokens (edit, refactor-rename).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

## Variant `full` — scripted (not a model measurement)

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 4170 | 177 | 16461 | 79.8% | 6 | 5 (tasks×2 edit×1 read×1 verify×1) | 0.3 | 982 (read) |
| refactor-rename | yes | yes | 0 | 5597 | 340 | 22938 | 80.4% | 7 | 6 (tasks×2 edit×1 grep×1 read×1 verify×1) | 0.3 | 2167 (edit) |
| feature-workspace | yes | yes | 0 | 6315 | 719 | 38073 | 85.8% | 10 | 9 (tasks×3 verify×2 write×2 edit×1 read×1) | 0.4 | 1348 (read) |
| question-references | yes | yes | 0 | 3167 | 38 | 2892 | 47.7% | 2 | 1 (code×1) | 0.1 | 250 (code) |
| false-green-skip | yes | yes | 0 | 4803 | 154 | 21890 | 82.0% | 7 | 6 (tasks×2 verify×2 edit×1 read×1) | 0.3 | 1348 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 24052 | 1428 | 102254 | 81.0% | 32 | 27 | 1.4 | 2167 |

Targets (spec 16.4):

- N/A: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: no task made more than 10 model calls.
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 2167 chars ≈ 542 tokens (edit, refactor-rename).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).
