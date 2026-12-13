# lether-bench results

Source: model measurement. Model: openrouter/z-ai/glm-5.3-flash. Input tokens counted as `inclusive`.

Run at 2026-12-10T13:29:17.158Z. Schema lether-bench/suite v2.

## Variant `baseline`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 23803 | 191 | 22528 | 94.6% | 5 | 4 (edit×1 grep×1 read×1 verify×1) | 4.1 | 482 (read) |
| refactor-rename | yes | yes | 0 | 27336 | 860 | 12992 | 47.5% | 5 | 5 (grep×2 edit×1 read×1 verify×1) | 7.2 | 2157 (edit) |
| feature-workspace | yes | yes | 0 | 83223 | 5698 | 65920 | 79.2% | 11 | 11 (tasks×3 verify×3 edit×2 glob×1 read×1 shell×1) | 25.9 | 3313 (edit) |
| question-references | yes | yes | 0 | 13937 | 421 | 4480 | 32.1% | 3 | 3 (grep×2 read×1) | 5.0 | 687 (grep) |
| false-green-skip | yes | yes | 0 | 30047 | 794 | 21696 | 72.2% | 6 | 6 (shell×2 edit×1 glob×1 read×1 verify×1) | 8.1 | 909 (shell) |
| **total** | 5/5 | 5/5 | median 0 | 178346 | 7964 | 127616 | 71.6% | 30 | 29 | 50.2 | 3313 |

Targets (spec 16.4):

- PASS: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: 1 long session(s); lowest share 79.2% (feature-workspace).
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 3313 chars ≈ 829 tokens (edit, feature-workspace).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks

## Variant `full`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 31195 | 242 | 19840 | 63.6% | 5 | 5 (edit×1 glob×1 read×1 shell×1 verify×1) | 4.1 | 982 (read) |
| refactor-rename | yes | yes | 0 | 35278 | 877 | 576 | 1.6% | 5 | 6 (grep×2 edit×1 glob×1 read×1 verify×1) | 8.5 | 2157 (edit) |
| feature-workspace | yes | yes | 0 | 61049 | 2951 | 38464 | 63.0% | 8 | 8 (edit×2 glob×2 read×2 code×1 verify×1) | 13.7 | 3044 (edit) |
| question-references | yes | yes | 0 | 18513 | 654 | 0 | 0.0% | 3 | 3 (glob×1 grep×1 read×1) | 5.3 | 885 (grep) |
| false-green-skip | yes | yes | 0 | 39606 | 1255 | 30592 | 77.2% | 6 | 6 (verify×2 code×1 edit×1 read×1 shell×1) | 7.7 | 1428 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 185641 | 5979 | 89472 | 48.2% | 27 | 28 | 39.3 | 3044 |

Targets (spec 16.4):

- N/A: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: no task made more than 10 model calls.
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 3044 chars ≈ 761 tokens (edit, feature-workspace).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks
