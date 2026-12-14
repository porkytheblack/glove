# lether-bench results

Source: model measurement. Model: openrouter/deepseek/deepseek-v4-pro. Input tokens counted as `inclusive`.

Run at 2026-12-10T12:18:52.120Z. Schema lether-bench/suite v1.

## Variant `baseline`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 31265 | 740 | 23808 | 76.1% | 5 | 5 (read×2 edit×1 glob×1 verify×1) | 8.4 | 482 (read) |
| refactor-rename | yes | yes | 0 | 35195 | 1256 | 32000 | 90.9% | 5 | 9 (read×5 grep×2 edit×1 verify×1) | 7.8 | 2157 (edit) |
| feature-workspace | yes | yes | 1 | 166727 | 4750 | 137472 | 82.5% | 18 | 23 (tasks×7 glob×6 read×4 verify×4 edit×2) | 84.8 | 1631 (edit) |
| question-references | yes | yes | 0 | 18237 | 506 | 17152 | 94.1% | 3 | 3 (glob×1 grep×1 read×1) | 5.0 | 687 (grep) |
| false-green-skip | yes | yes | 0 | 32730 | 1095 | 30208 | 92.3% | 5 | 6 (read×2 edit×1 glob×1 shell×1 verify×1) | 10.1 | 1390 (shell) |
| **total** | 5/5 | 5/5 | median 0 | 284154 | 8347 | 240640 | 84.7% | 36 | 46 | 116.0 | 2157 |

Targets (spec 16.4):

- PASS: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: 1 long session(s); lowest share 82.5% (feature-workspace).
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 2157 chars ≈ 540 tokens (edit, refactor-rename).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

## Variant `full`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 39137 | 767 | 29696 | 75.9% | 5 | 5 (glob×2 edit×1 read×1 verify×1) | 9.5 | 982 (read) |
| refactor-rename | yes | yes | 0 | 44237 | 1672 | 32512 | 73.5% | 5 | 17 (edit×8 read×5 grep×2 glob×1 verify×1) | 13.0 | 733 (grep) |
| feature-workspace | yes | yes | 1 | 131849 | 3436 | 105728 | 80.2% | 13 | 15 (read×4 tasks×4 verify×4 edit×2 code×1) | 56.1 | 1701 (edit) |
| question-references | yes | yes | 0 | 22975 | 432 | 0 | 0.0% | 3 | 3 (grep×2 read×1) | 7.2 | 785 (grep) |
| false-green-skip | yes | yes | 0 | 39081 | 1105 | 30208 | 77.3% | 5 | 6 (read×2 code×1 edit×1 shell×1 verify×1) | 8.2 | 409 (read) |
| **total** | 5/5 | 5/5 | median 0 | 277279 | 7412 | 198144 | 71.5% | 31 | 46 | 94.0 | 1701 |

Targets (spec 16.4):

- PASS: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: 1 long session(s); lowest share 80.2% (feature-workspace).
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 1701 chars ≈ 426 tokens (edit, feature-workspace).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).
