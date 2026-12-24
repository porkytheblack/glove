# lether-bench results

Source: model measurement. Model: openrouter/xiaomi/mimo-v2.6-pro. Input tokens counted as `inclusive`.

Run at 2026-12-10T12:26:25.298Z. Schema lether-bench/suite v1.

## Variant `baseline`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 46348 | 956 | 18416 | 39.7% | 7 | 9 (read×3 verify×2 edit×1 glob×1 grep×1 shell×1) | 53.3 | 1399 (verify) |
| refactor-rename | yes | yes | 0 | 35127 | 989 | 20240 | 57.6% | 5 | 17 (edit×8 read×5 grep×2 glob×1 shell×1) | 23.3 | 683 (grep) |
| feature-workspace | yes | yes | 1 | 148789 | 14273 | 116752 | 78.5% | 14 | 24 (read×9 verify×6 tasks×4 edit×3 glob×1 shell×1) | 312.1 | 1687 (edit) |
| question-references | yes | yes | 0 | 18035 | 441 | 16720 | 92.7% | 3 | 4 (read×2 glob×1 grep×1) | 5.2 | 687 (grep) |
| false-green-skip | yes | yes | 0 | 34267 | 1417 | 31152 | 90.9% | 5 | 7 (read×3 shell×2 edit×1 glob×1) | 28.5 | 1390 (shell) |
| **total** | 5/5 | 5/5 | median 0 | 282566 | 18076 | 203280 | 71.9% | 34 | 61 | 422.4 | 1687 |

Targets (spec 16.4):

- PASS: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: 1 long session(s); lowest share 78.5% (feature-workspace).
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 1687 chars ≈ 422 tokens (edit, feature-workspace).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

## Variant `full`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 39253 | 472 | 27216 | 69.3% | 5 | 6 (read×2 edit×1 glob×1 grep×1 verify×1) | 5.5 | 506 (grep) |
| refactor-rename | yes | yes | 0 | 42949 | 1130 | 36864 | 85.8% | 5 | 11 (read×5 grep×3 edit×1 glob×1 shell×1) | 21.4 | 2157 (edit) |
| feature-workspace | yes | yes | 0 | 231075 | 9548 | 184352 | 79.8% | 16 | 22 (read×7 edit×4 tasks×4 verify×4 code×1 glob×1 shell×1) | 184.6 | 3572 (verify) |
| question-references | yes | yes | 0 | 15069 | 365 | 11648 | 77.3% | 2 | 2 (code×1 grep×1) | 4.4 | 785 (grep) |
| false-green-skip | yes | yes | 0 | 40781 | 654 | 38144 | 93.5% | 5 | 8 (read×2 verify×2 code×1 edit×1 glob×1 shell×1) | 25.1 | 1428 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 369127 | 12169 | 298224 | 80.8% | 33 | 49 | 241.1 | 3572 |

Targets (spec 16.4):

- PASS: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: 1 long session(s); lowest share 79.8% (feature-workspace).
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 3572 chars ≈ 893 tokens (verify, feature-workspace).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).
