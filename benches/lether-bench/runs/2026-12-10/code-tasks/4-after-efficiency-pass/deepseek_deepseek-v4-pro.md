# lether-bench results

Source: model measurement. Model: openrouter/deepseek/deepseek-v4-pro. Input tokens counted as `inclusive`.

Run at 2026-12-10T13:31:05.721Z. Schema lether-bench/suite v2.

## Variant `baseline`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 25952 | 727 | 15104 | 58.2% | 5 | 6 (read×3 edit×1 glob×1 verify×1) | 7.7 | 482 (read) |
| refactor-rename | yes | yes | 0 | 44726 | 1739 | 34304 | 76.7% | 7 | 14 (read×6 glob×2 grep×2 tasks×2 edit×1 verify×1) | 12.4 | 2157 (edit) |
| feature-workspace | yes | yes | 0 | 104899 | 3938 | 92416 | 88.1% | 14 | 23 (read×9 glob×5 edit×4 tasks×3 verify×2) | 103.7 | 1305 (edit) |
| question-references | yes | yes | 0 | 14823 | 431 | 13312 | 89.8% | 3 | 3 (glob×1 grep×1 read×1) | 6.5 | 687 (grep) |
| false-green-skip | yes | yes | 0 | 39524 | 1826 | 36096 | 91.3% | 7 | 10 (read×4 glob×2 shell×2 edit×1 verify×1) | 14.6 | 1392 (shell) |
| **total** | 5/5 | 5/5 | median 0 | 229924 | 8661 | 191232 | 83.2% | 36 | 56 | 144.9 | 2157 |

Targets (spec 16.4):

- PASS: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: 1 long session(s); lowest share 88.1% (feature-workspace).
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 2157 chars ≈ 540 tokens (edit, refactor-rename).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks

## Variant `full`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 33518 | 720 | 25600 | 76.4% | 5 | 7 (read×4 edit×1 glob×1 verify×1) | 7.3 | 482 (read) |
| refactor-rename | yes | yes | 0 | 45156 | 1221 | 34304 | 76.0% | 6 | 10 (read×5 edit×2 execute_js×1 grep×1 verify×1) | 10.9 | 1874 (edit) |
| feature-workspace | yes | yes | 0 | 97224 | 3324 | 80640 | 82.9% | 11 | 15 (edit×4 read×4 tasks×3 verify×2 code×1 glob×1) | 22.4 | 1767 (tasks) |
| question-references | yes | yes | 0 | 19297 | 419 | 12288 | 63.7% | 3 | 3 (grep×2 read×1) | 3.7 | 785 (grep) |
| false-green-skip | yes | yes | 0 | 34645 | 975 | 27136 | 78.3% | 5 | 6 (read×2 verify×2 edit×1 execute_js×1) | 9.1 | 1428 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 229840 | 6659 | 179968 | 78.3% | 30 | 41 | 53.4 | 1874 |

Targets (spec 16.4):

- PASS: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: 1 long session(s); lowest share 82.9% (feature-workspace).
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 1874 chars ≈ 469 tokens (edit, refactor-rename).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks
