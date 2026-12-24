# lether-bench results

Source: model measurement. Model: openrouter/z-ai/glm-5.3-flash. Input tokens counted as `inclusive`.

Run at 2026-12-10T12:42:11.794Z. Schema lether-bench/suite v1.

## Variant `baseline`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 43488 | 969 | 4544 | 10.4% | 7 | 6 (verify×2 edit×1 glob×1 read×1 shell×1) | 10.1 | 1400 (verify) |
| refactor-rename | yes | yes | 0 | 38902 | 936 | 27136 | 69.8% | 6 | 8 (read×3 grep×2 edit×1 glob×1 verify×1) | 9.8 | 2175 (edit) |
| feature-workspace | yes | yes | 1 | 157263 | 3336 | 110336 | 70.2% | 18 | 19 (edit×7 tasks×4 verify×4 read×3 glob×1) | 22.3 | 1777 (read) |
| question-references | yes | yes | 0 | 17606 | 497 | 16256 | 92.3% | 3 | 4 (grep×2 glob×1 read×1) | 3.9 | 1222 (read) |
| false-green-skip | yes | yes | 0 | 30961 | 937 | 20736 | 67.0% | 5 | 6 (verify×2 edit×1 glob×1 read×1 shell×1) | 10.2 | 1428 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 288220 | 6675 | 179008 | 62.1% | 39 | 43 | 56.3 | 2175 |

Targets (spec 16.4):

- PASS: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: 1 long session(s); lowest share 70.2% (feature-workspace).
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 2175 chars ≈ 544 tokens (edit, refactor-rename).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks

## Variant `full`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 60938 | 747 | 27648 | 45.4% | 8 | 8 (tasks×3 edit×1 glob×1 grep×1 read×1 verify×1) | 11.2 | 506 (grep) |
| refactor-rename | yes | yes | 0 | 41326 | 1287 | 23424 | 56.7% | 5 | 6 (grep×2 edit×1 glob×1 read×1 verify×1) | 11.4 | 2157 (edit) |
| feature-workspace | yes | yes | 0 | 58909 | 1580 | 42496 | 72.1% | 7 | 7 (edit×3 read×2 glob×1 verify×1) | 7.9 | 1843 (edit) |
| question-references | yes | yes | 0 | 22297 | 488 | 20800 | 93.3% | 3 | 3 (code×1 grep×1 read×1) | 3.1 | 785 (grep) |
| false-green-skip | yes | yes | 0 | 70665 | 1797 | 55552 | 78.6% | 9 | 9 (tasks×3 verify×2 edit×1 glob×1 read×1 shell×1) | 21.8 | 1428 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 254135 | 5899 | 169920 | 66.9% | 32 | 33 | 55.5 | 2157 |

Targets (spec 16.4):

- N/A: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: no task made more than 10 model calls.
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 2157 chars ≈ 540 tokens (edit, refactor-rename).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks
