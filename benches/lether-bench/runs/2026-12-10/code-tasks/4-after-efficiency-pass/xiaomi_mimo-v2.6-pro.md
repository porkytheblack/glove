# lether-bench results

Source: model measurement. Model: openrouter/xiaomi/mimo-v2.6-pro. Input tokens counted as `inclusive`.

Run at 2026-12-10T13:33:32.912Z. Schema lether-bench/suite v2.

## Variant `baseline`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 31603 | 517 | 20224 | 64.0% | 6 | 6 (read×2 verify×2 edit×1 glob×1) | 16.6 | 1400 (verify) |
| refactor-rename | yes | yes | 0 | 35410 | 872 | 21232 | 60.0% | 6 | 18 (edit×8 read×6 grep×2 glob×1 verify×1) | 12.1 | 683 (grep) |
| feature-workspace | yes | yes | 0 | 62943 | 4841 | 41984 | 66.7% | 7 | 15 (read×7 edit×4 verify×2 glob×1 shell×1) | 105.9 | 4731 (verify) |
| question-references | yes | yes | 0 | 14558 | 448 | 8976 | 61.7% | 3 | 3 (glob×1 grep×1 read×1) | 17.0 | 687 (grep) |
| false-green-skip | yes | yes | 0 | 36713 | 612 | 33056 | 90.0% | 7 | 9 (glob×2 read×2 shell×2 verify×2 edit×1) | 15.4 | 1428 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 181227 | 7290 | 125472 | 69.2% | 29 | 51 | 167.1 | 4731 |

Targets (spec 16.4):

- N/A: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: no task made more than 10 model calls.
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 4731 chars ≈ 1183 tokens (verify, feature-workspace).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks

## Variant `full`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 40127 | 528 | 29200 | 72.8% | 6 | 7 (read×3 edit×1 execute_js×1 shell×1 verify×1) | 16.4 | 482 (read) |
| refactor-rename | yes | yes | 0 | 36975 | 1066 | 15408 | 41.7% | 5 | 18 (edit×8 read×6 execute_js×2 glob×1 verify×1) | 52.9 | 750 (execute_js) |
| feature-workspace | yes | yes | 0 | 64159 | 2782 | 48144 | 75.0% | 8 | 10 (edit×4 execute_js×4 read×1 verify×1) | 88.8 | 1348 (read) |
| question-references | yes | yes | 0 | 19424 | 305 | 17920 | 92.3% | 3 | 3 (code×1 grep×1 read×1) | 10.3 | 785 (grep) |
| false-green-skip | yes | yes | 0 | 41523 | 508 | 37728 | 90.9% | 6 | 8 (shell×3 read×2 verify×2 edit×1) | 9.4 | 1428 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 202208 | 5189 | 148400 | 73.4% | 28 | 46 | 177.9 | 1428 |

Targets (spec 16.4):

- N/A: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: no task made more than 10 model calls.
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 1428 chars ≈ 357 tokens (verify, false-green-skip).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks
