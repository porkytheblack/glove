# lether-bench results

Source: model measurement. Model: openrouter/z-ai/glm-5.3-flash. Input tokens counted as `inclusive`.

Run at 2026-12-10T13:08:40.871Z. Schema lether-bench/suite v1.

## Variant `baseline`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 23784 | 233 | 18560 | 78.0% | 5 | 4 (edit×1 glob×1 read×1 verify×1) | 5.1 | 982 (read) |
| refactor-rename | yes | yes | 0 | 27231 | 872 | 4352 | 16.0% | 5 | 6 (grep×2 edit×1 glob×1 read×1 verify×1) | 9.3 | 2173 (edit) |
| feature-workspace | yes | yes | 0 | 49501 | 4196 | 22464 | 45.4% | 7 | 9 (edit×5 verify×2 glob×1 read×1) | 19.5 | 2247 (verify) |
| question-references | yes | yes | 0 | 14037 | 361 | 4672 | 33.3% | 3 | 3 (glob×1 grep×1 read×1) | 4.0 | 687 (grep) |
| false-green-skip | yes | yes | 0 | 35448 | 859 | 17984 | 50.7% | 7 | 8 (glob×2 read×2 verify×2 edit×1 shell×1) | 7.6 | 1428 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 150001 | 6521 | 68032 | 45.4% | 27 | 30 | 45.4 | 2247 |

Targets (spec 16.4):

- N/A: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: no task made more than 10 model calls.
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 2247 chars ≈ 562 tokens (verify, feature-workspace).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks; assertions changed in packages/units/test/units.test.js (1 line), in the turn that changed the code it checks

## Variant `full`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 39108 | 303 | 23552 | 60.2% | 6 | 6 (verify×2 code×1 edit×1 glob×1 read×1) | 5.6 | 1400 (verify) |
| refactor-rename | yes | yes | 0 | 42556 | 922 | 20032 | 47.1% | 6 | 6 (grep×2 read×2 edit×1 verify×1) | 5.9 | 2173 (edit) |
| feature-workspace | yes | yes | 0 | 58300 | 4396 | 34368 | 59.0% | 8 | 10 (read×4 glob×3 edit×1 shell×1 verify×1) | 17.9 | 3224 (edit) |
| question-references | yes | yes | 0 | 19004 | 641 | 5696 | 30.0% | 3 | 3 (code×1 grep×1 read×1) | 6.6 | 1285 (grep) |
| false-green-skip | yes | yes | 0 | 45545 | 1286 | 11776 | 25.9% | 7 | 7 (glob×2 verify×2 edit×1 read×1 shell×1) | 10.4 | 1428 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 204513 | 7548 | 95424 | 46.7% | 30 | 32 | 46.4 | 3224 |

Targets (spec 16.4):

- N/A: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: no task made more than 10 model calls.
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 3224 chars ≈ 806 tokens (edit, feature-workspace).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks
