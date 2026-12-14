# lether-bench results

Source: model measurement. Model: openrouter/deepseek/deepseek-v4.1-flash. Input tokens counted as `inclusive`.

Run at 2026-12-10T13:08:33.818Z. Schema lether-bench/suite v1.

## Variant `baseline`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 26090 | 576 | 15488 | 59.4% | 5 | 5 (edit×1 glob×1 read×1 shell×1 verify×1) | 5.7 | 1164 (read) |
| refactor-rename | yes | yes | 0 | 51507 | 1465 | 41728 | 81.0% | 8 | 11 (grep×3 glob×2 read×2 shell×2 edit×1 verify×1) | 15.2 | 2506 (shell) |
| feature-workspace | yes | yes | 0 | 77601 | 3561 | 59776 | 77.0% | 10 | 12 (edit×3 glob×2 read×2 verify×2 write×2 shell×1) | 17.7 | 5912 (verify) |
| question-references | yes | yes | 0 | 15704 | 372 | 14072 | 89.6% | 3 | 3 (glob×1 grep×1 read×1) | 2.7 | 2133 (grep) |
| false-green-skip | yes | yes | 0 | 27344 | 646 | 19312 | 70.6% | 5 | 5 (verify×2 edit×1 read×1 shell×1) | 4.9 | 1427 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 198246 | 6620 | 150376 | 75.9% | 31 | 36 | 46.1 | 5912 |

Targets (spec 16.4):

- N/A: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: no task made more than 10 model calls.
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 5912 chars ≈ 1478 tokens (verify, feature-workspace).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks

## Variant `full`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 41912 | 527 | 33536 | 80.0% | 6 | 6 (verify×2 edit×1 glob×1 read×1 shell×1) | 4.5 | 1399 (verify) |
| refactor-rename | yes | yes | 0 | 38210 | 1122 | 23040 | 60.3% | 5 | 6 (grep×2 edit×1 glob×1 read×1 verify×1) | 7.3 | 2157 (edit) |
| feature-workspace | yes | yes | 0 | 79668 | 3803 | 60942 | 76.5% | 9 | 11 (edit×5 read×3 glob×1 shell×1 verify×1) | 17.6 | 1641 (read) |
| question-references | yes | yes | 0 | 19685 | 614 | 12672 | 64.4% | 3 | 4 (read×2 code×1 grep×1) | 3.7 | 785 (grep) |
| false-green-skip | yes | yes | 0 | 34768 | 688 | 27150 | 78.1% | 5 | 5 (shell×2 edit×1 read×1 verify×1) | 5.4 | 1392 (shell) |
| **total** | 5/5 | 5/5 | median 0 | 214243 | 6754 | 157340 | 73.4% | 28 | 32 | 38.6 | 2157 |

Targets (spec 16.4):

- N/A: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: no task made more than 10 model calls.
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 2157 chars ≈ 540 tokens (edit, refactor-rename).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks
