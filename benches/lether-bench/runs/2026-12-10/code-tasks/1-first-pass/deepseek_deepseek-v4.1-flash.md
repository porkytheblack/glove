# lether-bench results

Source: model measurement. Model: openrouter/deepseek/deepseek-v4.1-flash. Input tokens counted as `inclusive`.

Run at 2026-12-10T12:17:04.729Z. Schema lether-bench/suite v1.

## Variant `baseline`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 46950 | 944 | 32000 | 68.2% | 7 | 7 (verify×2 edit×1 glob×1 grep×1 read×1 shell×1) | 6.6 | 1400 (verify) |
| refactor-rename | yes | yes | 0 | 43491 | 1064 | 33634 | 77.3% | 6 | 7 (grep×2 edit×1 glob×1 read×1 shell×1 verify×1) | 7.0 | 2157 (edit) |
| feature-workspace | yes | yes | 1 | 203019 | 4857 | 161024 | 79.3% | 21 | 19 (verify×6 tasks×5 edit×4 glob×1 read×1 shell×1 write×1) | 24.6 | 2019 (read) |
| question-references | yes | yes | 0 | 19007 | 439 | 11520 | 60.6% | 3 | 3 (glob×1 grep×1 read×1) | 3.3 | 2117 (grep) |
| false-green-skip | yes | yes | 0 | 67857 | 1652 | 64354 | 94.8% | 10 | 10 (tasks×3 shell×2 verify×2 edit×1 glob×1 read×1) | 10.8 | 1428 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 380324 | 8956 | 302532 | 79.5% | 47 | 46 | 52.2 | 2157 |

Targets (spec 16.4):

- PASS: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: 1 long session(s); lowest share 79.3% (feature-workspace).
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 2157 chars ≈ 540 tokens (edit, refactor-rename).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

## Variant `full`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 94340 | 1592 | 79104 | 83.8% | 11 | 11 (tasks×4 glob×2 verify×2 edit×1 read×1 shell×1) | 10.4 | 1399 (verify) |
| refactor-rename | yes | yes | 0 | 61761 | 1299 | 43674 | 70.7% | 7 | 12 (read×5 tasks×3 grep×2 edit×1 verify×1) | 9.2 | 2157 (edit) |
| feature-workspace | yes | yes | 1 | 218301 | 5092 | 188928 | 86.5% | 18 | 18 (verify×6 tasks×5 edit×3 read×3 glob×1) | 21.7 | 2403 (edit) |
| question-references | yes | yes | 0 | 23350 | 416 | 8576 | 36.7% | 3 | 3 (code×1 grep×1 read×1) | 3.4 | 1285 (grep) |
| false-green-skip | yes | yes | 0 | 47446 | 735 | 32512 | 68.5% | 6 | 6 (shell×2 edit×1 glob×1 read×1 verify×1) | 5.8 | 1453 (shell) |
| **total** | 5/5 | 5/5 | median 0 | 445198 | 9134 | 352794 | 79.2% | 45 | 50 | 50.5 | 2403 |

Targets (spec 16.4):

- PASS: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: 2 long session(s); lowest share 83.8% (bugfix-median).
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 2403 chars ≈ 601 tokens (edit, feature-workspace).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).
