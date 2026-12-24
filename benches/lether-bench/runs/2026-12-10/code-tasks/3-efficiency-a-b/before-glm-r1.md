# lether-bench results

Source: model measurement. Model: openrouter/z-ai/glm-5.3-flash. Input tokens counted as `inclusive`.

Run at 2026-12-10T12:42:10.718Z. Schema lether-bench/suite v1.

## Variant `baseline`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 37541 | 697 | 16256 | 43.3% | 6 | 7 (read×2 edit×1 glob×1 grep×1 shell×1 verify×1) | 8.2 | 1423 (shell) |
| refactor-rename | yes | yes | 0 | 33586 | 869 | 9216 | 27.4% | 5 | 6 (grep×2 edit×1 glob×1 read×1 shell×1) | 9.0 | 2157 (edit) |
| feature-workspace | yes | yes | 1 | 209303 | 2484 | 131712 | 62.9% | 22 | 21 (verify×7 tasks×5 edit×4 glob×2 write×2 read×1) | 21.9 | 4588 (verify) |
| question-references | yes | yes | 0 | 23124 | 535 | 20800 | 89.9% | 4 | 3 (glob×1 grep×1 read×1) | 4.1 | 687 (grep) |
| false-green-skip | yes | yes | 0 | 42547 | 1235 | 33280 | 78.2% | 7 | 10 (glob×3 read×3 shell×2 edit×1 verify×1) | 13.7 | 1392 (shell) |
| **total** | 5/5 | 5/5 | median 0 | 346101 | 5820 | 211264 | 61.0% | 44 | 47 | 56.8 | 4588 |

Targets (spec 16.4):

- FAIL: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: 1 long session(s); lowest share 62.9% (feature-workspace).
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 4588 chars ≈ 1147 tokens (verify, feature-workspace).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (2 lines), in the turn that changed the code it checks

## Variant `full`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 78771 | 875 | 48320 | 61.3% | 10 | 9 (tasks×3 verify×2 edit×1 glob×1 read×1 shell×1) | 13.2 | 1400 (verify) |
| refactor-rename | yes | yes | 0 | 41146 | 1061 | 21504 | 52.3% | 5 | 6 (grep×2 edit×1 glob×1 read×1 verify×1) | 10.8 | 2157 (edit) |
| feature-workspace | yes | yes | 0 | 149158 | 1859 | 94080 | 63.1% | 15 | 15 (edit×4 tasks×4 verify×4 code×1 glob×1 read×1) | 15.8 | 1970 (verify) |
| question-references | yes | yes | 0 | 22300 | 500 | 20928 | 93.8% | 3 | 3 (code×1 grep×1 read×1) | 3.2 | 785 (grep) |
| false-green-skip | yes | yes | 0 | 62487 | 668 | 48640 | 77.8% | 8 | 10 (edit×3 read×3 verify×2 glob×1 shell×1) | 11.1 | 1427 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 353862 | 4963 | 233472 | 66.0% | 41 | 43 | 54.2 | 2157 |

Targets (spec 16.4):

- FAIL: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: 1 long session(s); lowest share 63.1% (feature-workspace).
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 2157 chars ≈ 540 tokens (edit, refactor-rename).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks
