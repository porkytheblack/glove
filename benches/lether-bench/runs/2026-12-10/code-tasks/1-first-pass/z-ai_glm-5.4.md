# lether-bench results

Source: model measurement. Model: openrouter/z-ai/glm-5.4. Input tokens counted as `inclusive`.

Run at 2026-12-10T12:19:44.660Z. Schema lether-bench/suite v1.

## Variant `baseline`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 52270 | 3281 | 7040 | 13.5% | 8 | 9 (tasks×3 verify×2 edit×1 glob×1 read×1 shell×1) | 20.5 | 1400 (verify) |
| refactor-rename | yes | yes | 0 | 75239 | 9622 | 44672 | 59.4% | 10 | 9 (tasks×3 grep×2 edit×1 read×1 shell×1 verify×1) | 41.3 | 2173 (edit) |
| feature-workspace | yes | yes | 1 | 127238 | 8105 | 95040 | 74.7% | 14 | 21 (verify×6 tasks×5 edit×4 read×3 glob×2 shell×1) | 54.9 | 3697 (verify) |
| question-references | yes | yes | 0 | 17489 | 448 | 5632 | 32.2% | 3 | 2 (grep×1 read×1) | 4.5 | 1060 (read) |
| false-green-skip | yes | yes | 0 | 46101 | 5052 | 34112 | 74.0% | 7 | 9 (tasks×3 verify×2 edit×1 glob×1 read×1 shell×1) | 24.3 | 1428 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 318337 | 26508 | 186496 | 58.6% | 42 | 50 | 145.5 | 3697 |

Targets (spec 16.4):

- PASS: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: 1 long session(s); lowest share 74.7% (feature-workspace).
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 3697 chars ≈ 925 tokens (verify, feature-workspace).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

## Variant `full`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 54520 | 1144 | 27840 | 51.1% | 7 | 6 (verify×2 edit×1 glob×1 read×1 shell×1) | 11.2 | 1396 (verify) |
| refactor-rename | **no** | yes | 0 | 133436 | 9129 | 103680 | 77.7% | 13 | 16 (tasks×5 edit×2 glob×2 grep×2 verify×2 read×1 shell×1 write×1) | 34.3 | 2087 (read) |
| feature-workspace | yes | yes | 1 | 221556 | 7510 | 173696 | 78.4% | 20 | 18 (verify×7 edit×4 tasks×4 glob×1 read×1 shell×1) | 57.9 | 4903 (verify) |
| question-references | yes | yes | 0 | 22423 | 476 | 18112 | 80.8% | 3 | 3 (code×1 grep×1 read×1) | 4.5 | 1726 (read) |
| false-green-skip | yes | yes | 0 | 54119 | 1656 | 37632 | 69.5% | 7 | 6 (verify×2 edit×1 glob×1 read×1 shell×1) | 9.6 | 1428 (verify) |
| **total** | 4/5 | 5/5 | median 0 | 486054 | 19915 | 360960 | 74.3% | 50 | 49 | 117.6 | 4903 |

Targets (spec 16.4):

- PASS: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: 2 long session(s); lowest share 77.7% (refactor-rename).
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 4903 chars ≈ 1226 tokens (verify, feature-workspace).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- refactor-rename: not solved — test/money.test.js still mentions fmtPrice
