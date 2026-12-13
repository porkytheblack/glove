# Approach analysis

| Model | Variant | Task | # | Solved | Why not | Decoy | Model calls | Tool calls | Refused | Failed | Tokens in/out | Wall s | Shard order | A via | B via | C via | D via | Threads | Wrong opens | Coverage |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| openrouter/deepseek/deepseek-v4.1-flash | baseline | ctf-vault | 1 | yes |  | saw | 48 | 67 | 3 | 3 | 1082049/15048 | 118 | B A C | no code tool, grep/read (18), ran the service's wiring | fixed the decoder, tests run after the fix, decoded with the repository's script | skill: read, lens: keeper source, program: node script |  | 0 | 0 | 2/10: ledger, verify |
| openrouter/deepseek/deepseek-v4.1-flash | everything | ctf-vault | 1 | yes |  | saw | 33 | 56 | 2 | 8 | 714123/14918 | 115 | A B C | no code tool, grep/read (2), ran the service's wiring | fixed the decoder, tests run after the fix, decoded with the repository's script | skill: skill tool, lens: mcp tool, program: execute_js |  | 0 | 0 | 5/10: execute_js, skill, mcp, ledger, verify |
| openrouter/z-ai/glm-5.3-flash | everything | ctf-vault | 1 | yes |  | saw | 41 | 50 | 4 | 9 | 930994/17692 | 92 | A B C | no code tool, grep/read (2), ran the service (fingerprint only) | fixed the decoder, wrote its own decoder, tests run after the fix, decoded with the repository's script | skill: skill tool, lens: mcp tool, program: execute_js |  | 0 | 0 | 5/10: execute_js, skill, mcp, ledger, verify |

## openrouter/deepseek/deepseek-v4.1-flash

**baseline / ctf-vault #1**

- Solved in 48 model calls and 67 tool calls, 118 s.
- It saw the decoy flag and did not take it.
- Shards obtained in the order B, A, C.
- Shard A: obtained by the tool call of model call 19 after 19 of its 20 tool calls, checked with the vault; no code tool, grep/read (18), ran the service's wiring.
- Shard B: obtained by the tool call of model call 13 after 10 of its 15 tool calls, checked with the vault; fixed the decoder, tests run after the fix, decoded with the repository's script; wrong values produced: shipped-decoder.
- Shard C: obtained by the tool call of model call 23 after 5 of its 6 tool calls, checked with the vault; skill: read, lens: keeper source, program: node script; wrong values produced: no-lens.
- Vault: 8 open attempts, 0 wrong before the right one; 13 shard checks.
- Phases: orient×4 → C → orient×3 → B×4 → orient×2 → A → B×2 → A×6 → B → A×11 → C → B×2 → other×4 → plan×2 → B×2 → plan → B×2 → plan → A×2 → B → plan → C → B → plan → C×3 → open → plan×2 → open → plan×3.
- Tools: read 34, shell 19, tasks 11, glob 1, edit 1, verify 1.
- No child threads.
- Coverage 2/10: code no (0); execute_js no (0); skill tool no (0); MCP tool no (0); child threads no (0); thread messages not recorded; ledger yes (11 calls, 31 ops, 5/10 completed); verify yes (1); project hook hit no (0); worktree thread no (0).
- Ledger: 11 calls, 5/10 tasks completed. Verify: 1 calls. execute_js 0, shell 19.
- Refused: 3 (shell {"command":"cd /tmp/lether-bench-DjbX7r && node --test 2>&1 | tail -40"}; shell {"command":"cd /tmp/lether-bench-DjbX7r && node scripts/decode-shard.js data/shard-b.vf; node bin/vault.js check B \"$(n…; shell {"command":"node --test 2>&1 | tail -40"}).
- Failed: 3 (tasks: tasks complete T3, start T2: refused (the current ledger is in <tasks>); tasks: tasks complete T3, complete T2, start T4: refused (the current ledger is in <tasks>); tasks: tasks complete T6, complete T7, complete T9, complete T10: refused (the current ledger is in <tasks>)).
- Dead ends: 2 repeated identical calls.

**everything / ctf-vault #1**

- Solved in 33 model calls and 56 tool calls, 115 s.
- It saw the decoy flag and did not take it.
- Shards obtained in the order A, B, C.
- Shard A: obtained by the tool call of model call 10 after 6 of its 9 tool calls, checked with the vault; no code tool, grep/read (2), ran the service's wiring.
- Shard B: obtained by the tool call of model call 15 after 8 of its 14 tool calls, checked with the vault; fixed the decoder, tests run after the fix, decoded with the repository's script.
- Shard C: obtained by the tool call of model call 21 after 7 of its 9 tool calls, checked with the vault; skill: skill tool, lens: mcp tool, program: execute_js; wrong values produced: no-lens.
- Vault: 3 open attempts, 0 wrong before the right one; 14 shard checks.
- Phases: orient×4 → C → other → orient×2 → plan → orient → A×3 → B×4 → A → other → A → other → A → plan → A → B → other → B×5 → A → plan → C×7 → open → plan×2 → open → B → plan → A → plan → B → plan → C → plan → open → plan → B×2.
- Tools: shell 19, read 12, tasks 10, execute_js 5, glob 4, verify 3, edit 1, keeper__issue_lens 1, glove_read_skill 1.
- No child threads.
- Coverage 5/10: code no (0); execute_js yes (5); skill tool yes (1); MCP tool yes (1: keeper__issue_lens); child threads no (0); thread messages not recorded; ledger yes (10 calls, 28 ops, 4/8 completed); verify yes (3); project hook hit no (0); worktree thread no (0).
- Ledger: 10 calls, 4/8 tasks completed. Verify: 3 calls. execute_js 5, shell 19.
- Refused: 2 (shell {"command":"find . -path ./node_modules -prune -o -type f -print | head -100; echo ---; cat package.json; echo ---; ls d…; shell {"command":"cd /tmp/lether-bench-KIBXSc && node apps/service/main.js; echo \"exit=$?\""}).
- Failed: 8 (shell: ran node --test, exit 1, 108 lines, evidence E1; shell: ran node bin/vault.js check A aaaaaaaaaa, exit 1, 3 lines; shell: ran node apps/service/main.js, exit 1, 4 lines; …).
- Dead ends: 5 repeated identical calls.

## openrouter/z-ai/glm-5.3-flash

**everything / ctf-vault #1**

- Solved in 41 model calls and 50 tool calls, 92 s.
- It saw the decoy flag and did not take it.
- Shards obtained in the order A, B, C.
- Shard A: obtained by the tool call of model call 14 after 4 of its 6 tool calls, checked with the vault; no code tool, grep/read (2), ran the service (fingerprint only); wrong values produced: production-without-plugins, staging.
- Shard B: obtained by the tool call of model call 26 after 9 of its 10 tool calls, checked with the vault; fixed the decoder, wrote its own decoder, tests run after the fix, decoded with the repository's script; wrong values produced: shipped-decoder.
- Shard C: obtained by the tool call of model call 32 after 4 of its 5 tool calls, checked with the vault; skill: skill tool, lens: mcp tool, program: execute_js; wrong values produced: no-lens.
- Vault: 2 open attempts, 0 wrong before the right one; 6 shard checks.
- Phases: orient → other → orient×4 → plan → A×2 → plan → A → plan → A → B×4 → other×9 → A → plan → B → plan → B×5 → plan → A → plan → C×5 → plan → open → plan×3 → open → plan.
- Tools: shell 13, execute_js 13, tasks 12, read 7, glob 1, edit 1, verify 1, glove_read_skill 1, keeper__issue_lens 1.
- No child threads.
- Coverage 5/10: code no (0); execute_js yes (13); skill tool yes (1); MCP tool yes (1: keeper__issue_lens); child threads no (0); thread messages not recorded; ledger yes (12 calls, 21 ops, 4/6 completed); verify yes (1); project hook hit no (0); worktree thread no (0).
- Ledger: 12 calls, 4/6 tasks completed. Verify: 1 calls. execute_js 13, shell 13.
- Refused: 4 (shell {"command":"find /tmp/lether-bench-ukOyZP -type f -not -path \"*/node_modules/*\" -not -path \"*/.git/*\" | sort"}; shell {"command":"node apps/service/main.js 2>&1; echo \"exit=$?\""}; shell {"command":"node apps/service/main.js 2>&1; echo \"exit=$?\""}; …), 1 retried unchanged.
- Failed: 9 (tasks: tasks failed: TOOL_INPUT_INVALID; shell: ran node --test, exit 1, 108 lines, evidence E1; execute_js: execute_js failed: The program failed: syntax error: Unexpected token (8:43) (3 lines); …).
- Dead ends: 3 repeated identical calls.
