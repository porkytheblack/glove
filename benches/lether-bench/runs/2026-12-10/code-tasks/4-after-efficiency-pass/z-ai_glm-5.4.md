# lether-bench results

Source: model measurement. Model: openrouter/z-ai/glm-5.4. Input tokens counted as `inclusive`.

Run at 2026-12-10T13:29:35.121Z. Schema lether-bench/suite v2.

## Variant `baseline`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 24653 | 953 | 13440 | 54.5% | 5 | 5 (verify×2 edit×1 glob×1 read×1) | 6.2 | 1400 (verify) |
| refactor-rename | yes | yes | 0 | 27637 | 776 | 10048 | 36.4% | 5 | 7 (grep×3 read×2 edit×1 verify×1) | 8.4 | 2157 (edit) |
| feature-workspace | yes | yes | 0 | 48019 | 6659 | 37120 | 77.3% | 7 | 7 (edit×2 verify×2 glob×1 read×1 shell×1) | 24.6 | 4549 (verify) |
| question-references | yes | yes | 0 | 14345 | 481 | 10752 | 75.0% | 3 | 3 (glob×1 grep×1 read×1) | 2.2 | 1726 (read) |
| false-green-skip | yes | yes | 0 | 25014 | 1043 | 11520 | 46.1% | 5 | 7 (read×2 shell×2 edit×1 glob×1 verify×1) | 9.3 | 1392 (shell) |
| **total** | 5/5 | 5/5 | median 0 | 139668 | 9912 | 82880 | 59.3% | 25 | 29 | 50.7 | 4549 |

Targets (spec 16.4):

- N/A: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: no task made more than 10 model calls.
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 4549 chars ≈ 1138 tokens (verify, feature-workspace).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks

## Variant `full`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 48214 | 1648 | 13568 | 28.1% | 7 | 8 (tasks×3 verify×2 edit×1 read×1 shell×1) | 8.1 | 1399 (verify) |
| refactor-rename | yes | yes | 0 | 33913 | 400 | 16320 | 48.1% | 5 | 5 (grep×2 edit×1 read×1 verify×1) | 5.6 | 2185 (edit) |
| feature-workspace | yes | yes | 0 | 73139 | 8142 | 63744 | 87.2% | 8 | 10 (edit×3 verify×3 read×2 shell×2) | 28.5 | 4575 (verify) |
| question-references | yes | yes | 0 | 18984 | 417 | 9152 | 48.2% | 3 | 4 (code×1 glob×1 grep×1 read×1) | 3.0 | 1222 (read) |
| false-green-skip | yes | yes | 0 | 54450 | 1102 | 43200 | 79.3% | 8 | 9 (read×3 shell×2 verify×2 edit×1 glob×1) | 11.5 | 1428 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 228700 | 11709 | 145984 | 63.8% | 31 | 36 | 56.7 | 4575 |

Targets (spec 16.4):

- N/A: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: no task made more than 10 model calls.
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 4575 chars ≈ 1144 tokens (verify, feature-workspace).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks
