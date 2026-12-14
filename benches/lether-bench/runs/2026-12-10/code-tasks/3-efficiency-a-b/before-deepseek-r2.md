# lether-bench results

Source: model measurement. Model: openrouter/deepseek/deepseek-v4.1-flash. Input tokens counted as `inclusive`.

Run at 2026-12-10T12:42:36.159Z. Schema lether-bench/suite v1.

## Variant `baseline`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 54844 | 845 | 47360 | 86.4% | 8 | 10 (tasks×3 glob×2 verify×2 edit×1 read×1 shell×1) | 7.1 | 1400 (verify) |
| refactor-rename | yes | yes | 0 | 74970 | 3318 | 62692 | 83.6% | 9 | 13 (tasks×5 grep×3 edit×1 glob×1 read×1 shell×1 verify×1) | 18.1 | 2157 (edit) |
| feature-workspace | yes | yes | 0 | 156736 | 3399 | 136960 | 87.4% | 18 | 18 (tasks×5 read×4 edit×3 verify×3 glob×2 write×1) | 18.9 | 3293 (read) |
| question-references | yes | yes | 0 | 19842 | 440 | 12928 | 65.2% | 3 | 3 (glob×1 grep×1 read×1) | 2.9 | 2645 (grep) |
| false-green-skip | yes | yes | 0 | 64049 | 2893 | 54272 | 84.7% | 9 | 12 (tasks×4 verify×3 shell×2 edit×1 glob×1 read×1) | 18.9 | 1428 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 370441 | 10895 | 314212 | 84.8% | 47 | 56 | 65.9 | 3293 |

Targets (spec 16.4):

- PASS: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: 1 long session(s); lowest share 87.4% (feature-workspace).
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 3293 chars ≈ 824 tokens (read, feature-workspace).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks

## Variant `full`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 56562 | 810 | 45568 | 80.6% | 7 | 7 (read×2 verify×2 edit×1 glob×1 shell×1) | 7.5 | 1400 (verify) |
| refactor-rename | yes | yes | 0 | 85869 | 3646 | 70064 | 81.6% | 9 | 12 (tasks×5 grep×2 read×2 edit×1 shell×1 verify×1) | 21.0 | 2157 (edit) |
| feature-workspace | yes | yes | 1 | 250155 | 5312 | 216064 | 86.4% | 21 | 23 (tasks×5 verify×5 read×4 glob×3 edit×2 shell×2 execute_js×1 write×1) | 25.0 | 5926 (verify) |
| question-references | yes | yes | 0 | 23230 | 559 | 15488 | 66.7% | 3 | 3 (code×1 grep×1 read×1) | 3.8 | 1222 (read) |
| false-green-skip | yes | yes | 0 | 67016 | 1673 | 56832 | 84.8% | 8 | 11 (tasks×3 shell×2 verify×2 code×1 edit×1 glob×1 read×1) | 13.1 | 1428 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 482832 | 12000 | 404016 | 83.7% | 48 | 56 | 70.4 | 5926 |

Targets (spec 16.4):

- PASS: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: 1 long session(s); lowest share 86.4% (feature-workspace).
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 5926 chars ≈ 1482 tokens (verify, feature-workspace).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks
