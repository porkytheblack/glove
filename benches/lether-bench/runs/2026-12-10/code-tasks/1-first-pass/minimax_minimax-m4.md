# lether-bench results

Source: model measurement. Model: openrouter/minimax/minimax-m4. Input tokens counted as `inclusive`.

Run at 2026-12-10T12:22:37.878Z. Schema lether-bench/suite v1.

## Variant `baseline`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 54737 | 1058 | 46644 | 85.2% | 8 | 10 (read×3 shell×2 verify×2 edit×1 glob×1 grep×1) | 16.7 | 1399 (verify) |
| refactor-rename | yes | yes | 0 | 36445 | 1202 | 33252 | 91.2% | 5 | 6 (grep×2 edit×1 glob×1 read×1 verify×1) | 14.1 | 2268 (read) |
| feature-workspace | yes | yes | 0 | 214985 | 9437 | 200088 | 93.1% | 19 | 28 (tasks×12 shell×8 edit×2 verify×2 write×2 glob×1 read×1) | 101.2 | 2019 (read) |
| question-references | yes | yes | 0 | 18933 | 427 | 17680 | 93.4% | 3 | 3 (glob×1 grep×1 read×1) | 7.5 | 1726 (read) |
| false-green-skip | yes | yes | 0 | 55013 | 1554 | 52364 | 95.2% | 8 | 11 (tasks×3 glob×2 shell×2 verify×2 edit×1 read×1) | 19.0 | 1428 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 380113 | 13678 | 350028 | 92.1% | 43 | 58 | 158.4 | 2268 |

Targets (spec 16.4):

- PASS: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: 1 long session(s); lowest share 93.1% (feature-workspace).
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 2268 chars ≈ 567 tokens (read, refactor-rename).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

## Variant `full`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 57970 | 611 | 49412 | 85.2% | 7 | 7 (verify×2 code×1 edit×1 glob×1 read×1 shell×1) | 12.5 | 1400 (verify) |
| refactor-rename | yes | yes | 0 | 92088 | 14013 | 79356 | 86.2% | 9 | 14 (tasks×4 grep×3 code×1 edit×1 execute_js×1 glob×1 read×1 shell×1 verify×1) | 154.8 | 2907 (execute_js) |
| feature-workspace | yes | yes | 1 | 211375 | 7596 | 192872 | 91.2% | 17 | 23 (verify×8 tasks×5 edit×4 read×2 code×1 execute_js×1 glob×1 shell×1) | 82.6 | 4907 (verify) |
| question-references | yes | yes | 0 | 24239 | 410 | 16456 | 67.9% | 3 | 4 (read×2 code×1 grep×1) | 9.4 | 1802 (grep) |
| false-green-skip | yes | yes | 0 | 40988 | 1222 | 32808 | 80.0% | 5 | 6 (verify×2 edit×1 glob×1 read×1 shell×1) | 18.0 | 1428 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 426660 | 23852 | 370904 | 86.9% | 41 | 54 | 277.4 | 4907 |

Targets (spec 16.4):

- PASS: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: 1 long session(s); lowest share 91.2% (feature-workspace).
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 4907 chars ≈ 1227 tokens (verify, feature-workspace).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).
