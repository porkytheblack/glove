# lether-bench results

Source: model measurement. Model: openrouter/minimax/minimax-m3.1-flash. Input tokens counted as `inclusive`.

Run at 2026-12-10T13:30:53.345Z. Schema lether-bench/suite v2.

## Variant `baseline`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 40309 | 796 | 28897 | 71.7% | 7 | 7 (shell×2 verify×2 edit×1 glob×1 read×1) | 18.9 | 1399 (verify) |
| refactor-rename | yes | yes | 0 | 47444 | 1964 | 38530 | 81.2% | 7 | 15 (edit×5 grep×3 glob×2 read×2 verify×2 shell×1) | 11.7 | 2087 (read) |
| feature-workspace | yes | yes | 0 | 154213 | 8507 | 136892 | 88.8% | 18 | 19 (verify×6 edit×3 tasks×3 read×2 shell×2 write×2 glob×1) | 82.4 | 4691 (verify) |
| question-references | yes | yes | 0 | 20656 | 824 | 10368 | 50.2% | 4 | 5 (read×2 glob×1 grep×1 shell×1) | 5.4 | 687 (grep) |
| false-green-skip | yes | yes | 0 | 52693 | 1477 | 44928 | 85.3% | 9 | 11 (read×4 edit×2 shell×2 verify×2 glob×1) | 7.8 | 1428 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 315315 | 13568 | 259615 | 82.3% | 45 | 57 | 126.1 | 4691 |

Targets (spec 16.4):

- PASS: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: 1 long session(s); lowest share 88.8% (feature-workspace).
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 4691 chars ≈ 1173 tokens (verify, feature-workspace).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks

## Variant `full`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 33252 | 520 | 20716 | 62.3% | 5 | 4 (code×1 edit×1 read×1 verify×1) | 6.2 | 982 (read) |
| refactor-rename | yes | yes | 0 | 57884 | 2023 | 46720 | 80.7% | 7 | 15 (edit×5 grep×4 shell×3 glob×1 read×1 verify×1) | 11.2 | 2087 (read) |
| feature-workspace | yes | yes | 0 | 86918 | 5488 | 69504 | 80.0% | 10 | 14 (tasks×3 edit×2 shell×2 verify×2 write×2 code×1 glob×1 read×1) | 29.6 | 1348 (read) |
| question-references | yes | yes | 0 | 20073 | 392 | 7474 | 37.2% | 3 | 3 (code×1 grep×1 read×1) | 3.4 | 1222 (read) |
| false-green-skip | yes | yes | 0 | 65872 | 1352 | 51584 | 78.3% | 9 | 10 (read×3 edit×2 shell×2 verify×2 code×1) | 9.5 | 1428 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 263999 | 9775 | 195998 | 74.2% | 34 | 46 | 59.9 | 2087 |

Targets (spec 16.4):

- N/A: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: no task made more than 10 model calls.
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 2087 chars ≈ 522 tokens (read, refactor-rename).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks
