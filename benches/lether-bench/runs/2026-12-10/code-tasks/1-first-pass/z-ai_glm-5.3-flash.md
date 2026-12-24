# lether-bench results

Source: model measurement. Model: openrouter/z-ai/glm-5.3-flash. Input tokens counted as `inclusive`.

Run at 2026-12-10T12:17:10.745Z. Schema lether-bench/suite v1.

## Variant `baseline`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 35842 | 1027 | 0 | 0.0% | 6 | 5 (edit×1 glob×1 read×1 shell×1 verify×1) | 8.7 | 982 (read) |
| refactor-rename | yes | yes | 0 | 33446 | 965 | 13824 | 41.3% | 5 | 6 (grep×2 edit×1 glob×1 read×1 verify×1) | 10.5 | 2157 (edit) |
| feature-workspace | yes | yes | 2 | 249101 | 3317 | 147200 | 59.1% | 26 | 24 (verify×8 edit×6 tasks×6 read×2 glob×1 shell×1) | 29.8 | 1464 (verify) |
| question-references | yes | yes | 0 | 17358 | 586 | 0 | 0.0% | 3 | 3 (glob×1 grep×1 read×1) | 4.0 | 687 (grep) |
| false-green-skip | yes | yes | 0 | 42552 | 669 | 32512 | 76.4% | 7 | 6 (verify×2 edit×1 glob×1 read×1 shell×1) | 9.9 | 1427 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 378299 | 6564 | 193536 | 51.2% | 47 | 44 | 63.0 | 2157 |

Targets (spec 16.4):

- FAIL: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: 1 long session(s); lowest share 59.1% (feature-workspace).
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 2157 chars ≈ 540 tokens (edit, refactor-rename).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

## Variant `full`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 37346 | 511 | 0 | 0.0% | 5 | 6 (read×2 edit×1 glob×1 shell×1 verify×1) | 5.7 | 482 (read) |
| refactor-rename | yes | yes | 0 | 41236 | 1176 | 21504 | 52.1% | 5 | 6 (grep×2 edit×1 glob×1 read×1 verify×1) | 11.5 | 2157 (edit) |
| feature-workspace | yes | yes | 0 | 68870 | 1650 | 36864 | 53.5% | 8 | 8 (edit×4 code×1 glob×1 read×1 verify×1) | 9.2 | 1789 (edit) |
| question-references | yes | yes | 0 | 22281 | 548 | 0 | 0.0% | 3 | 3 (code×1 grep×1 read×1) | 4.5 | 785 (grep) |
| false-green-skip | yes | yes | 0 | 62490 | 1063 | 47296 | 75.7% | 8 | 10 (verify×4 read×3 code×1 edit×1 shell×1) | 15.5 | 1427 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 232223 | 4948 | 105664 | 45.5% | 29 | 33 | 46.4 | 2157 |

Targets (spec 16.4):

- N/A: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: no task made more than 10 model calls.
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 2157 chars ≈ 540 tokens (edit, refactor-rename).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).
