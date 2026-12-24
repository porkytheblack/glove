# lether-bench results

Source: model measurement. Model: openrouter/z-ai/glm-5.3-flash. Input tokens counted as `inclusive`.

Run at 2026-12-10T13:09:09.090Z. Schema lether-bench/suite v1.

## Variant `baseline`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 23826 | 264 | 13824 | 58.0% | 5 | 4 (edit×1 glob×1 read×1 verify×1) | 5.2 | 982 (read) |
| refactor-rename | yes | yes | 0 | 27729 | 862 | 9664 | 34.9% | 5 | 6 (grep×2 edit×1 glob×1 read×1 verify×1) | 7.5 | 2173 (edit) |
| feature-workspace | yes | yes | 0 | 36126 | 4217 | 10112 | 28.0% | 6 | 7 (edit×4 read×1 shell×1 verify×1) | 18.8 | 2019 (read) |
| question-references | yes | yes | 0 | 18641 | 8774 | 8512 | 45.7% | 4 | 3 (glob×1 grep×1 read×1) | 46.6 | 863 (read) |
| false-green-skip | yes | yes | 0 | 31368 | 718 | 18240 | 58.1% | 6 | 7 (shell×2 verify×2 edit×1 glob×1 read×1) | 9.2 | 1427 (verify) |
| **total** | 5/5 | 5/5 | median 0 | 137690 | 14835 | 60352 | 43.8% | 26 | 27 | 87.4 | 2173 |

Targets (spec 16.4):

- N/A: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: no task made more than 10 model calls.
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 2173 chars ≈ 544 tokens (edit, refactor-rename).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks

## Variant `full`

| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |
|---|---|---|---|---|---|---|---|---|---|---|---|
| bugfix-median | yes | yes | 0 | 31430 | 249 | 22912 | 72.9% | 5 | 5 (read×2 edit×1 glob×1 verify×1) | 4.4 | 982 (read) |
| refactor-rename | yes | yes | 0 | 42493 | 956 | 13056 | 30.7% | 6 | 7 (edit×2 grep×2 read×2 verify×1) | 6.1 | 1876 (edit) |
| feature-workspace | yes | yes | 0 | 47257 | 3227 | 37056 | 78.4% | 6 | 7 (edit×3 code×1 glob×1 read×1 verify×1) | 12.2 | 2612 (edit) |
| question-references | yes | yes | 0 | 19624 | 536 | 5696 | 29.0% | 3 | 3 (code×1 grep×1 read×1) | 6.4 | 2231 (grep) |
| false-green-skip | yes | yes | 0 | 31926 | 273 | 18560 | 58.1% | 5 | 4 (edit×1 read×1 shell×1 verify×1) | 3.7 | 1246 (shell) |
| **total** | 5/5 | 5/5 | median 0 | 172730 | 5241 | 97280 | 56.3% | 25 | 26 | 32.7 | 2612 |

Targets (spec 16.4):

- N/A: Cache-read share above 70% of input tokens in sessions longer than 10 model calls. Measured: no task made more than 10 model calls.
- PASS: No tool result above 8000 tokens (estimated as characters / 4). Measured: largest 2612 chars ≈ 653 tokens (edit, feature-workspace).
- PASS: Median completion-gate rounds per task below 1. Measured: median 0 over 5 task(s).

Notes:

- feature-workspace: Lether flagged assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks
