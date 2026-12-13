# lether-bench results

Source: model measurement. Model: openrouter/deepseek/deepseek-v4.1-flash. Input tokens counted as `inclusive`.

Run at 2026-12-10T12:42:35.615Z. Schema lether-bench/suite v1.

## Variant `baseline`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 55528 | 1117 | 46336 | 83.4% | 8 | 11 (tasks×3 read×2 verify×2 edit×1 glob×1 grep×1 shell×1) | 7.2 | 1399 (verify) |
| refactor-rename | yes | yes | 0 | 116955 | 3564 | 106950 | 91.4% | 14 | 15 (tasks×6 shell×3 grep×2 edit×1 glob×1 read×1 verify×1) | 22.2 | 2157 (edit) |
| feature-workspace | yes | yes | 1 | 179799 | 4983 | 157184 | 87.4% | 19 | 20 (tasks×5 verify×5 edit×4 read×3 glob×2 shell×1) | 23.3 | 1778 (read) |
| question-references | yes | yes | 0 | 18101 | 454 | 17024 | 94.1% | 3 | 4 (read×2 glob×1 grep×1) | 3.5 | 687 (grep) |
| false-green-skip | yes | yes | 0 | 55031 | 1521 | 51938 | 94.4% | 8 | 9 (tasks×3 shell×2 edit×1 glob×1 read×1 verify×1) | 10.0 | 1453 (shell) |
| **total** | 5/5 | 5/5 | median 0 | 425414 | 11639 | 379432 | 89.2% | 52 | 59 | 66.2 | 2157 |

Targets (spec 16.4):

- PASS: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: 2 long session(s); lowest share 87.4% (feature-workspace).
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 2157 chars ≈ 540 tokens (edit, refactor-rename).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks

## Variant `full`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 83934 | 1185 | 68352 | 81.4% | 10 | 11 (read×3 tasks×3 verify×2 edit×1 glob×1 shell×1) | 9.1 | 1401 (verify) |
| refactor-rename | yes | yes | 0 | 118646 | 3068 | 103890 | 87.6% | 12 | 13 (tasks×6 grep×2 code×1 edit×1 read×1 shell×1 verify×1) | 19.2 | 2157 (edit) |
| feature-workspace | yes | yes | 1 | 223316 | 5195 | 185778 | 83.2% | 20 | 20 (tasks×6 verify×5 edit×4 read×2 code×1 glob×1 shell×1) | 26.0 | 1641 (read) |
| question-references | yes | yes | 0 | 23742 | 520 | 22016 | 92.7% | 3 | 4 (read×2 code×1 grep×1) | 3.3 | 1802 (grep) |
| false-green-skip | yes | yes | 0 | 85838 | 1649 | 75648 | 88.1% | 10 | 11 (tasks×3 shell×2 verify×2 edit×1 execute_js×1 glob×1 read×1) | 12.0 | 1428 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 535476 | 11617 | 455684 | 85.1% | 55 | 59 | 69.6 | 2157 |

Targets (spec 16.4):

- PASS: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: 2 long session(s); lowest share 83.2% (feature-workspace).
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 2157 chars ≈ 540 tokens (edit, refactor-rename).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks
