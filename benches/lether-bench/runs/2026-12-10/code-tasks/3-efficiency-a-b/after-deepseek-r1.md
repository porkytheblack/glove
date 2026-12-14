# lether-bench results

Source: model measurement. Model: openrouter/deepseek/deepseek-v4.1-flash. Input tokens counted as `inclusive`.

Run at 2026-12-10T13:08:15.899Z. Schema lether-bench/suite v1.

## Variant `baseline`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 32776 | 662 | 25856 | 78.9% | 6 | 6 (verify×2 edit×1 glob×1 grep×1 read×1) | 6.8 | 1398 (verify) |
| refactor-rename | yes | yes | 0 | 29363 | 900 | 20480 | 69.7% | 5 | 6 (grep×2 edit×1 glob×1 read×1 verify×1) | 8.6 | 2157 (edit) |
| feature-workspace | yes | yes | 0 | 47886 | 2332 | 31360 | 65.5% | 7 | 8 (edit×3 read×2 glob×1 shell×1 verify×1) | 12.0 | 2101 (edit) |
| question-references | yes | yes | 0 | 20113 | 412 | 14336 | 71.3% | 4 | 3 (grep×2 read×1) | 3.2 | 1060 (read) |
| false-green-skip | yes | yes | 0 | 32243 | 717 | 25210 | 78.2% | 6 | 6 (verify×2 edit×1 glob×1 read×1 shell×1) | 5.6 | 1428 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 162381 | 5023 | 117242 | 72.2% | 28 | 29 | 36.0 | 2157 |

Targets (spec 16.4):

- N/A: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: no task made more than 10 model calls.
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 2157 chars ≈ 540 tokens (edit, refactor-rename).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks

## Variant `full`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 40987 | 436 | 33280 | 81.2% | 6 | 6 (read×2 verify×2 edit×1 glob×1) | 4.9 | 1399 (verify) |
| refactor-rename | yes | yes | 0 | 36899 | 961 | 22144 | 60.0% | 5 | 6 (grep×2 edit×1 glob×1 read×1 verify×1) | 6.7 | 2157 (edit) |
| feature-workspace | yes | yes | 0 | 37171 | 2096 | 17280 | 46.5% | 5 | 8 (write×3 read×2 edit×1 shell×1 verify×1) | 10.9 | 970 (read) |
| question-references | yes | yes | 0 | 19508 | 323 | 7584 | 38.9% | 3 | 3 (code×1 grep×1 read×1) | 4.1 | 785 (grep) |
| false-green-skip | yes | yes | 0 | 34825 | 506 | 21266 | 61.1% | 5 | 5 (verify×2 edit×1 read×1 shell×1) | 4.5 | 1429 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 169390 | 4322 | 101554 | 60.0% | 24 | 28 | 31.0 | 2157 |

Targets (spec 16.4):

- N/A: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: no task made more than 10 model calls.
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 2157 chars ≈ 540 tokens (edit, refactor-rename).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks
