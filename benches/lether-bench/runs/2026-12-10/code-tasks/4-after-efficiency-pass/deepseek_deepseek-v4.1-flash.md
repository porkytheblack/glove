# lether-bench results

Source: model measurement. Model: openrouter/deepseek/deepseek-v4.1-flash. Input tokens counted as `inclusive`.

Run at 2026-12-10T13:29:09.569Z. Schema lether-bench/suite v2.

## Variant `baseline`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 46127 | 1101 | 38144 | 82.7% | 8 | 9 (shell×3 read×2 verify×2 edit×1 glob×1) | 8.9 | 1400 (verify) |
| refactor-rename | yes | yes | 0 | 36226 | 1353 | 32512 | 89.7% | 6 | 7 (edit×2 grep×2 glob×1 read×1 verify×1) | 11.8 | 1925 (edit) |
| feature-workspace | yes | yes | 0 | 43364 | 3195 | 33272 | 76.7% | 7 | 10 (edit×2 glob×2 read×2 write×2 shell×1 verify×1) | 15.4 | 1454 (edit) |
| question-references | yes | yes | 0 | 15153 | 438 | 13440 | 88.7% | 3 | 3 (glob×1 grep×1 read×1) | 3.3 | 1726 (read) |
| false-green-skip | yes | yes | 0 | 38148 | 580 | 29704 | 77.9% | 7 | 7 (shell×2 verify×2 edit×1 glob×1 read×1) | 6.6 | 1428 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 179018 | 6667 | 147072 | 82.2% | 31 | 36 | 46.1 | 1925 |

Targets (spec 16.4):

- N/A: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: no task made more than 10 model calls.
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 1925 chars ≈ 482 tokens (edit, refactor-rename).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks

## Variant `full`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 41404 | 543 | 32896 | 79.5% | 6 | 6 (verify×2 code×1 edit×1 glob×1 read×1) | 5.4 | 1400 (verify) |
| refactor-rename | yes | yes | 0 | 37689 | 1065 | 22016 | 58.4% | 5 | 11 (edit×5 grep×3 read×2 verify×1) | 8.1 | 1198 (read) |
| feature-workspace | yes | yes | 0 | 61458 | 3046 | 44928 | 73.1% | 7 | 10 (edit×6 read×2 glob×1 verify×1) | 14.7 | 1256 (edit) |
| question-references | yes | yes | 0 | 20129 | 321 | 12800 | 63.6% | 3 | 3 (code×1 grep×1 read×1) | 2.9 | 1802 (grep) |
| false-green-skip | yes | yes | 0 | 34657 | 577 | 19796 | 57.1% | 5 | 5 (shell×2 edit×1 read×1 verify×1) | 5.2 | 1392 (shell) |
| **total** | 5/5 | 5/5 | median 0 | 195337 | 5552 | 132436 | 67.8% | 26 | 35 | 36.3 | 1802 |

Targets (spec 16.4):

- N/A: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: no task made more than 10 model calls.
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 1802 chars ≈ 451 tokens (grep, question-references).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks
