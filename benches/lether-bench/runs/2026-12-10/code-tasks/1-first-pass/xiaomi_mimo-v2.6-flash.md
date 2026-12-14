# lether-bench results

Source: model measurement. Model: openrouter/xiaomi/mimo-v2.6-flash. Input tokens counted as `inclusive`.

Run at 2026-12-10T12:21:40.358Z. Schema lether-bench/suite v1.

## Variant `baseline`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 30948 | 336 | 5664 | 18.3% | 5 | 7 (read×3 edit×1 glob×1 shell×1 verify×1) | 19.3 | 482 (read) |
| refactor-rename | yes | yes | 0 | 41310 | 802 | 22624 | 54.8% | 6 | 19 (edit×10 read×5 grep×2 glob×1 verify×1) | 18.7 | 683 (grep) |
| feature-workspace | yes | yes | 0 | 83818 | 2359 | 71552 | 85.4% | 10 | 19 (read×7 edit×4 tasks×3 glob×2 verify×2 shell×1) | 88.2 | 4500 (verify) |
| question-references | yes | yes | 0 | 18068 | 264 | 16736 | 92.6% | 3 | 4 (read×2 glob×1 grep×1) | 18.9 | 687 (grep) |
| false-green-skip | yes | yes | 0 | 31860 | 506 | 27840 | 87.4% | 5 | 8 (read×3 shell×2 edit×1 glob×1 verify×1) | 28.3 | 1454 (shell) |
| **total** | 5/5 | 5/5 | median 0 | 206004 | 4267 | 144416 | 70.1% | 29 | 57 | 173.4 | 4500 |

Targets (spec 16.4):

- N/A: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: no task made more than 10 model calls.
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 4500 chars ≈ 1125 tokens (verify, feature-workspace).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

## Variant `full`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 36712 | 341 | 18272 | 49.8% | 5 | 6 (read×2 edit×1 glob×1 shell×1 verify×1) | 47.5 | 482 (read) |
| refactor-rename | yes | yes | 0 | 43064 | 856 | 34848 | 80.9% | 5 | 18 (edit×8 read×6 grep×2 glob×1 shell×1) | 26.9 | 733 (grep) |
| feature-workspace | yes | yes | 0 | 52319 | 1614 | 38272 | 73.2% | 6 | 10 (edit×4 read×4 glob×1 verify×1) | 67.7 | 924 (edit) |
| question-references | yes | yes | 0 | 21864 | 300 | 14080 | 64.4% | 3 | 3 (glob×1 grep×1 read×1) | 28.2 | 785 (grep) |
| false-green-skip | yes | yes | 0 | 55709 | 533 | 52192 | 93.7% | 7 | 9 (shell×3 read×2 verify×2 edit×1 glob×1) | 34.5 | 1428 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 209668 | 3644 | 157664 | 75.2% | 26 | 46 | 204.9 | 1428 |

Targets (spec 16.4):

- N/A: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: no task made more than 10 model calls.
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 1428 chars ≈ 357 tokens (verify, false-green-skip).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).
