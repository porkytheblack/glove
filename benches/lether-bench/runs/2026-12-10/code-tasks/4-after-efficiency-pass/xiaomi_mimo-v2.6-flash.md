# lether-bench results

Source: model measurement. Model: openrouter/xiaomi/mimo-v2.6-flash. Input tokens counted as `inclusive`.

Run at 2026-12-10T13:36:34.539Z. Schema lether-bench/suite v2.

## Variant `baseline`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 26153 | 367 | 14528 | 55.6% | 5 | 6 (read×2 edit×1 glob×1 shell×1 verify×1) | 12.8 | 1174 (shell) |
| refactor-rename | yes | yes | 0 | 25247 | 719 | 10272 | 40.7% | 5 | 10 (edit×5 grep×2 glob×1 read×1 verify×1) | 82.0 | 1686 (read) |
| feature-workspace | yes | yes | 0 | 79137 | 2498 | 56928 | 71.9% | 10 | 15 (edit×5 read×4 verify×3 glob×1 shell×1 write×1) | 90.4 | 4517 (verify) |
| question-references | yes | yes | 0 | 9292 | 234 | 8704 | 93.7% | 2 | 2 (glob×1 grep×1) | 10.5 | 687 (grep) |
| false-green-skip | yes | yes | 0 | 38473 | 512 | 34624 | 90.0% | 7 | 9 (read×3 shell×3 edit×1 glob×1 verify×1) | 16.4 | 1391 (shell) |
| **total** | 5/5 | 5/5 | median 0 | 178302 | 4330 | 125056 | 70.1% | 29 | 42 | 212.1 | 4517 |

Targets (spec 16.4):

- N/A: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: no task made more than 10 model calls.
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 4517 chars ≈ 1130 tokens (verify, feature-workspace).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks; assertions changed in packages/units/test/units.test.js (1 line), in the turn that changed the code it checks

## Variant `full`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 41416 | 417 | 29568 | 71.4% | 6 | 8 (read×3 verify×2 edit×1 glob×1 shell×1) | 25.8 | 1398 (verify) |
| refactor-rename | yes | yes | 0 | 34382 | 745 | 7552 | 22.0% | 5 | 13 (edit×8 grep×2 glob×1 read×1 verify×1) | 185.1 | 1686 (read) |
| feature-workspace | yes | yes | 0 | 66778 | 1825 | 48896 | 73.2% | 8 | 10 (edit×4 read×2 verify×2 glob×1 write×1) | 80.3 | 4468 (verify) |
| question-references | yes | yes | 0 | 18988 | 388 | 17408 | 91.7% | 3 | 4 (read×2 glob×1 grep×1) | 11.1 | 785 (grep) |
| false-green-skip | yes | yes | 0 | 40504 | 428 | 35072 | 86.6% | 6 | 8 (read×3 verify×2 edit×1 glob×1 shell×1) | 12.6 | 1428 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 202068 | 3803 | 138496 | 68.5% | 28 | 43 | 315.0 | 4468 |

Targets (spec 16.4):

- N/A: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: no task made more than 10 model calls.
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 4468 chars ≈ 1117 tokens (verify, feature-workspace).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks
