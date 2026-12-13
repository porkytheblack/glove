# lether-bench results

Source: model measurement. Model: openrouter/minimax/minimax-m3.1-flash. Input tokens counted as `inclusive`.

Run at 2026-12-10T12:20:58.551Z. Schema lether-bench/suite v1.

## Variant `baseline`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 38428 | 552 | 25344 | 66.0% | 6 | 6 (glob×2 edit×1 read×1 shell×1 verify×1) | 6.5 | 1164 (read) |
| refactor-rename | yes | yes | 0 | 229671 | 5657 | 207920 | 90.5% | 23 | 27 (tasks×7 grep×5 read×4 verify×4 edit×3 shell×3 glob×1) | 42.8 | 2157 (edit) |
| feature-workspace | yes | yes | 0 | 151765 | 7890 | 119692 | 78.9% | 16 | 18 (tasks×6 edit×4 shell×3 read×2 verify×2 glob×1) | 56.9 | 2019 (read) |
| question-references | yes | yes | 0 | 19299 | 471 | 12288 | 63.7% | 3 | 3 (glob×1 grep×1 read×1) | 2.7 | 2133 (grep) |
| false-green-skip | yes | yes | 0 | 135673 | 3490 | 117248 | 86.4% | 17 | 18 (tasks×9 shell×3 verify×3 edit×1 glob×1 read×1) | 43.3 | 1453 (shell) |
| **total** | 5/5 | 5/5 | median 0 | 574836 | 18060 | 482492 | 83.9% | 65 | 72 | 152.3 | 2157 |

Targets (spec 16.4):

- PASS: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: 3 long session(s); lowest share 78.9% (feature-workspace).
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 2157 chars ≈ 540 tokens (edit, refactor-rename).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

## Variant `full`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 57475 | 847 | 48512 | 84.4% | 7 | 7 (glob×2 verify×2 edit×1 read×1 shell×1) | 6.4 | 1399 (verify) |
| refactor-rename | yes | yes | 0 | 312867 | 10818 | 285824 | 91.4% | 26 | 33 (shell×8 tasks×8 edit×5 execute_js×3 grep×3 verify×3 read×2 glob×1) | 94.6 | 2992 (execute_js) |
| feature-workspace | yes | yes | 0 | 146213 | 5616 | 125471 | 85.8% | 14 | 17 (edit×5 tasks×5 read×2 verify×2 code×1 glob×1 shell×1) | 43.2 | 1348 (read) |
| question-references | yes | yes | 0 | 23269 | 594 | 8448 | 36.3% | 3 | 2 (code×1 read×1) | 3.3 | 1996 (read) |
| false-green-skip | yes | yes | 0 | 124120 | 2939 | 106112 | 85.5% | 14 | 15 (tasks×4 read×3 shell×2 verify×2 code×1 edit×1 execute_js×1 glob×1) | 36.7 | 1428 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 663944 | 20814 | 574367 | 86.5% | 64 | 74 | 184.1 | 2992 |

Targets (spec 16.4):

- PASS: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: 3 long session(s); lowest share 85.5% (false-green-skip).
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 2992 chars ≈ 748 tokens (execute_js, refactor-rename).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).
