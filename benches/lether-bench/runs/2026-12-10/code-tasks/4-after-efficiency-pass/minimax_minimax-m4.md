# lether-bench results

Source: model measurement. Model: openrouter/minimax/minimax-m4. Input tokens counted as `inclusive`.

Run at 2026-12-10T13:30:32.337Z. Schema lether-bench/suite v2.

## Variant `baseline`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 33157 | 402 | 26772 | 80.7% | 6 | 5 (verify×2 edit×1 glob×1 read×1) | 12.1 | 1400 (verify) |
| refactor-rename | yes | yes | 0 | 30757 | 999 | 27652 | 89.9% | 5 | 6 (grep×2 edit×1 glob×1 read×1 verify×1) | 13.4 | 2268 (read) |
| feature-workspace | yes | yes | 0 | 32854 | 3357 | 28076 | 85.5% | 5 | 6 (edit×2 verify×2 glob×1 read×1) | 34.7 | 3351 (verify) |
| question-references | yes | yes | 0 | 16416 | 401 | 14852 | 90.5% | 3 | 5 (read×3 grep×1 shell×1) | 8.2 | 1566 (grep) |
| false-green-skip | yes | yes | 0 | 46797 | 667 | 44508 | 95.1% | 8 | 10 (glob×3 read×2 shell×2 verify×2 edit×1) | 13.6 | 1428 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 159981 | 5826 | 141860 | 88.7% | 27 | 32 | 82.0 | 3351 |

Targets (spec 16.4):

- N/A: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: no task made more than 10 model calls.
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 3351 chars ≈ 838 tokens (verify, feature-workspace).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks

## Variant `full`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 42389 | 501 | 35056 | 82.7% | 6 | 8 (read×3 verify×2 code×1 edit×1 glob×1) | 9.2 | 1398 (verify) |
| refactor-rename | yes | yes | 0 | 46895 | 1207 | 38024 | 81.1% | 6 | 7 (grep×3 code×1 edit×1 read×1 verify×1) | 17.1 | 2157 (edit) |
| feature-workspace | yes | yes | 0 | 85068 | 3323 | 72288 | 85.0% | 9 | 12 (read×4 edit×3 verify×3 glob×1 shell×1) | 37.8 | 4715 (verify) |
| question-references | yes | yes | 0 | 20640 | 417 | 13960 | 67.6% | 3 | 3 (code×1 grep×1 read×1) | 7.4 | 1802 (grep) |
| false-green-skip | yes | yes | 0 | 43004 | 533 | 35680 | 83.0% | 6 | 9 (glob×2 read×2 shell×2 verify×2 edit×1) | 11.3 | 1428 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 237996 | 5981 | 195008 | 81.9% | 30 | 39 | 82.7 | 4715 |

Targets (spec 16.4):

- N/A: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: no task made more than 10 model calls.
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 4715 chars ≈ 1179 tokens (verify, feature-workspace).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks; assertions changed in packages/units/test/units.test.js (1 line), in the turn that changed the code it checks
