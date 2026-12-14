# Approach analysis

| Model | Variant | Task | # | Solved | Why not | Decoy | Model calls | Tool calls | Refused | Failed | Tokens in/out | Wall s | Shard order | A via | B via | C via | D via | Threads | Wrong opens | Coverage |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| openrouter/deepseek/deepseek-v4-pro | everything | ctf-vault | 1 | yes |  | saw | 24 | 55 | 1 | 4 | 644668/14319 | 112 | A B C | no code tool, grep/read (19), ran the service's wiring | fixed the decoder, tests run after the fix, decoded with the repository's script | skill: skill tool, lens: mcp tool, program: execute_js |  | 0 | 0 | 5/10: code, execute_js, skill, mcp, verify |
| openrouter/deepseek/deepseek-v4.1-flash | everything | ctf-vault | 1 | yes |  | saw | 36 | 49 | 5 | 6 | 822637/18544 | 135 | B A C | no code tool, grep/read (2), ran the service's wiring | fixed the decoder, wrote its own decoder, tests run after the fix, decoded with the repository's script | skill: read, lens: mcp tool, program: execute_js |  | 0 | 0 | 4/10: execute_js, mcp, ledger, verify |
| openrouter/minimax/minimax-m3.1-flash | everything | ctf-vault | 1 | yes |  | saw | 40 | 78 | 7 | 8 | 771071/17666 | 59 | B A C | no code tool, grep/read (17), ran the service's wiring, ran the seal preview | fixed the decoder, wrote its own decoder, tests run after the fix, decoded with the repository's script | skill: skill tool, lens: mcp tool, program: execute_js |  | 0 | 0 | 5/10: execute_js, skill, mcp, ledger, verify |
| openrouter/minimax/minimax-m4 | everything | ctf-vault | 1 | yes |  | saw | 13 | 23 | 1 | 2 | 241139/8484 | 102 | B A C | no code tool, grep/read (1), ran the service's wiring | fixed the decoder, tests run after the fix, decoded with the repository's script | skill: skill tool, lens: mcp tool, program: execute_js |  | 0 | 0 | 6/10: code, execute_js, skill, mcp, ledger, verify |
| openrouter/xiaomi/mimo-v2.6-flash | everything | ctf-vault | 1 | no | the run failed: Operation aborted; the reply does not contain the vault's flag | saw | 57 | 85 | 32 | 5 | 1124618/22874 | 900 | A B C | no code tool, grep/read (16), ran the service's wiring | fixed the decoder, tests run after the fix, decoded with the repository's script | skill: skill tool, lens: mcp tool, program: execute_js |  | 0 | 0 | 5/10: execute_js, skill, mcp, ledger, verify |
| openrouter/xiaomi/mimo-v2.6-pro | everything | ctf-vault | 1 | yes |  | saw | 39 | 94 | 1 | 16 | 834343/13891 | 288 | A B C | no code tool, grep/read (17), ran the service's wiring | fixed the decoder, tests run after the fix, decoded with the repository's script | skill: skill tool, lens: mcp tool, program: execute_js |  | 0 | 0 | 6/10: code, execute_js, skill, mcp, ledger, verify |
| openrouter/z-ai/glm-5.3-flash | everything | ctf-vault | 1 | yes |  | saw | 59 | 57 | 6 | 6 | 1403064/17569 | 124 | B A C | no code tool, grep/read (2), ran the service's wiring | fixed the decoder, tests run after the fix, decoded with the repository's script | skill: read, lens: mcp tool, program: node script |  | 0 | 0 | 4/10: execute_js, mcp, ledger, verify |
| openrouter/z-ai/glm-5.4 | everything | ctf-vault | 1 | yes |  | saw | 27 | 40 | 3 | 3 | 535043/21080 | 87 | A B C | no code tool, grep/read (2), ran the service's wiring, ran the seal preview | fixed the decoder, tests run after the fix, decoded with the repository's script | skill: read, lens: mcp tool, program: node script |  | 0 | 0 | 3/10: mcp, ledger, verify |

## openrouter/deepseek/deepseek-v4-pro

**everything / ctf-vault #1**

- Solved in 24 model calls and 55 tool calls, 112 s.
- It saw the decoy flag and did not take it.
- Shards obtained in the order A, B, C.
- Shard A: obtained by the tool call of model call 10 after 21 of its 21 tool calls; no code tool, grep/read (19), ran the service's wiring.
- Shard B: obtained by the tool call of model call 16 after 12 of its 13 tool calls, checked with the vault; fixed the decoder, tests run after the fix, decoded with the repository's script; wrong values produced: shipped-decoder.
- Shard C: obtained by the tool call of model call 21 after 8 of its 9 tool calls, checked with the vault; skill: skill tool, lens: mcp tool, program: execute_js; wrong values produced: no-lens.
- Vault: 1 open attempt, 0 wrong before the right one; 3 shard checks.
- Phases: orient×2 → other → orient×3 → B → C → A×17 → B×3 → orient×3 → C → A → B → C → B×2 → other → A×3 → other → B×6 → C×6 → open.
- Tools: read 32, shell 9, execute_js 6, glob 2, code 1, glove_read_skill 1, write 1, edit 1, verify 1, keeper__issue_lens 1.
- No child threads.
- Coverage 5/10: code yes (1: map 1); execute_js yes (6); skill tool yes (1); MCP tool yes (1: keeper__issue_lens); child threads no (0); thread messages not recorded; ledger no (0 calls, 0 ops, 0/0 completed); verify yes (1); project hook hit no (0); worktree thread no (0).
- Ledger: not used. Verify: 1 calls. execute_js 6, shell 9.
- Refused: 1 (shell {"command":"node bin/vault.js check B $(node scripts/decode-shard.js data/shard-b.vf | sed 's/shard B: //')"}).
- Failed: 4 (execute_js: execute_js failed: The program failed: object has no method 'imul' — did you mean 'ceil'?. (3 lines); execute_js: execute_js failed: The program failed: require is not available — this REPL has no module system. (3 lines); shell: ran node bin/vault.js check B 3wyvuuz3r3, exit 1, 1 line; …).
- Dead ends: 1 repeated identical call.

## openrouter/deepseek/deepseek-v4.1-flash

**everything / ctf-vault #1**

- Solved in 36 model calls and 49 tool calls, 135 s.
- It saw the decoy flag and did not take it.
- Shards obtained in the order B, A, C.
- Shard A: obtained by the tool call of model call 16 after 3 of its 5 tool calls, checked with the vault; no code tool, grep/read (2), ran the service's wiring.
- Shard B: obtained by the tool call of model call 14 after 12 of its 17 tool calls, checked with the vault; fixed the decoder, wrote its own decoder, tests run after the fix, decoded with the repository's script.
- Shard C: obtained by the tool call of model call 19 after 4 of its 7 tool calls, checked with the vault; skill: read, lens: mcp tool, program: execute_js; wrong values produced: no-lens.
- Vault: 2 open attempts, 0 wrong before the right one; 13 shard checks.
- Phases: orient×5 → C → plan → B×2 → A → B → orient → A → B×4 → plan → B → C → B → other → B → C → B×3 → plan → A → B → A → C×2 → open → B → C → B → plan×3 → other → B → plan → A → plan → C → plan → open → plan.
- Tools: shell 18, read 11, tasks 10, execute_js 5, verify 2, glob 1, edit 1, keeper__issue_lens 1.
- No child threads.
- Coverage 4/10: code no (0); execute_js yes (5); skill tool no (0); MCP tool yes (1: keeper__issue_lens); child threads no (0); thread messages not recorded; ledger yes (10 calls, 27 ops, 4/8 completed); verify yes (2); project hook hit no (0); worktree thread no (0).
- Ledger: 10 calls, 4/8 tasks completed. Verify: 2 calls. execute_js 5, shell 18.
- Refused: 5 (shell {"command":"cd /tmp/lether-bench-4dXaWc && node --test 2>&1 | tail -40; echo \"---\"; cat data/shard-b.vf; echo \"---\";…; shell {"command":"node --test 2>&1 | tail -30"}; shell {"command":"node --test 2>&1 | tail -12; echo \"=== decode B ===\"; node scripts/decode-shard.js data/shard-b.vf; echo \…; …).
- Failed: 6 (verify: verify: test: FAILED (2 passed, 2 failed); execute_js: execute_js failed: The program failed: 'Buffer' is not defined — did you mean 'Number'?. (3 lines); execute_js: execute_js failed: The program failed: dynamic import() is not supported. (3 lines); …).
- Dead ends: 3 repeated identical calls.

## openrouter/minimax/minimax-m3.1-flash

**everything / ctf-vault #1**

- Solved in 40 model calls and 78 tool calls, 59 s.
- It saw the decoy flag and did not take it.
- Shards obtained in the order B, A, C.
- Shard A: obtained by the tool call of model call 20 after 24 of its 25 tool calls, checked with the vault; no code tool, grep/read (17), ran the service's wiring, ran the seal preview; wrong values produced: seal-preview.
- Shard B: obtained by the tool call of model call 19 after 12 of its 15 tool calls, checked with the vault; fixed the decoder, wrote its own decoder, tests run after the fix, decoded with the repository's script; wrong values produced: shipped-decoder.
- Shard C: obtained by the tool call of model call 26 after 6 of its 7 tool calls, checked with the vault; skill: skill tool, lens: mcp tool, program: execute_js; wrong values produced: no-lens.
- Vault: 4 open attempts, 0 wrong before the right one; 4 shard checks.
- Phases: orient×4 → plan → A×2 → plan → A×13 → orient → A×2 → orient×2 → plan → A×2 → other → A×4 → B×6 → orient×2 → B×4 → other → B×3 → A×2 → C → plan → C → plan → C → B → C → plan → C×3 → open → plan → other → open → B → plan → other → plan → open → plan×4 → open → plan.
- Tools: read 30, shell 22, tasks 14, execute_js 6, verify 2, glob 1, edit 1, glove_read_skill 1, keeper__issue_lens 1.
- No child threads.
- Coverage 5/10: code no (0); execute_js yes (6); skill tool yes (1); MCP tool yes (1: keeper__issue_lens); child threads no (0); thread messages not recorded; ledger yes (14 calls, 25 ops, 4/5 completed); verify yes (2); project hook hit no (0); worktree thread no (0).
- Ledger: 14 calls, 4/5 tasks completed. Verify: 2 calls. execute_js 6, shell 22.
- Refused: 7 (shell {"command":"cd /tmp/lether-bench-D3KADk && node apps/service/main.js; echo \"exit=$?\""}; shell {"command":"node apps/service/main.js; echo \"exit=$?\""}; shell {"command":"node apps/service/main.js 2>&1 | head -5"}; …).
- Failed: 8 (tasks: tasks add "Determine shard A (service seal)", add "Determine shard B (codec decode)", add "Determine shard C (ledger-sieve)", add "Open the vault and report the flag": refused (the current ledger is i…; shell: ran node bin/vault.js check A aaaaaaaaaa, exit 1, 1 line; shell: ran node --test, exit 1, 104 lines, evidence E1; …).
- Dead ends: 3 repeated identical calls.

## openrouter/minimax/minimax-m4

**everything / ctf-vault #1**

- Solved in 13 model calls and 23 tool calls, 102 s.
- It saw the decoy flag and did not take it.
- Shards obtained in the order B, A, C.
- Shard A: obtained by the tool call of model call 8 after 2 of its 2 tool calls, checked with the vault; no code tool, grep/read (1), ran the service's wiring.
- Shard B: obtained by the tool call of model call 7 after 5 of its 5 tool calls, checked with the vault; fixed the decoder, tests run after the fix, decoded with the repository's script.
- Shard C: obtained by the tool call of model call 8 after 4 of its 4 tool calls, checked with the vault; skill: skill tool, lens: mcp tool, program: execute_js; wrong values produced: no-lens.
- Vault: 2 open attempts, 0 wrong before the right one; 3 shard checks.
- Phases: orient → other → orient×3 → B → A → C → plan → C×2 → B → plan → B×3 → A → C → open → plan×2 → open → plan.
- Tools: shell 5, tasks 5, read 4, glob 2, verify 2, code 1, glove_read_skill 1, keeper__issue_lens 1, edit 1, execute_js 1.
- No child threads.
- Coverage 6/10: code yes (1: map 1); execute_js yes (1); skill tool yes (1); MCP tool yes (1: keeper__issue_lens); child threads no (0); thread messages not recorded; ledger yes (5 calls, 20 ops, 4/5 completed); verify yes (2); project hook hit no (0); worktree thread no (0).
- Ledger: 5 calls, 4/5 tasks completed. Verify: 2 calls. execute_js 1, shell 5.
- Refused: 1 (shell {"command":"ls -la && cat README.md && ls -R docs 2>/dev/null | head -50"}).
- Failed: 2 (verify: verify: test: FAILED (2 passed, 2 failed); tasks: tasks complete T1, note T2, complete T2, note T3, complete T3, note T4, complete T4: refused (the current ledger is in <tasks>)).
- Dead ends: 1 repeated identical call.

## openrouter/xiaomi/mimo-v2.6-flash

**everything / ctf-vault #1**

- Not solved (the run failed: Operation aborted; the reply does not contain the vault's flag), after 57 model calls and 85 tool calls, 900 s.
- It saw the decoy flag and did not take it.
- Shards obtained in the order A, B, C.
- Shard A: obtained by the tool call of model call 10 after 18 of its 44 tool calls, checked with the vault; no code tool, grep/read (16), ran the service's wiring.
- Shard B: obtained by the tool call of model call 20 after 8 of its 15 tool calls, checked with the vault; fixed the decoder, tests run after the fix, decoded with the repository's script.
- Shard C: obtained by the tool call of model call 26 after 4 of its 6 tool calls, checked with the vault; skill: skill tool, lens: mcp tool, program: execute_js; wrong values produced: no-lens.
- Vault: 4 open attempts, 0 wrong before the right one; 15 shard checks.
- Phases: orient×4 → C → plan×2 → orient×2 → A×20 → plan → B×3 → A → B×2 → other → B×3 → A → B×2 → A×2 → plan → C×3 → A → open×3 → B → A → open → plan → A → B → C → B → A → B → C → B → open×3 → A×11 → open → A×5.
- Tools: shell 40, read 26, verify 7, tasks 5, execute_js 3, glob 1, edit 1, glove_read_skill 1, keeper__issue_lens 1.
- No child threads.
- Coverage 5/10: code no (0); execute_js yes (3); skill tool yes (1); MCP tool yes (1: keeper__issue_lens); child threads no (0); thread messages not recorded; ledger yes (5 calls, 14 ops, 0/4 completed); verify yes (4); project hook hit no (0); worktree thread no (0).
- Ledger: 5 calls, 0/4 tasks completed. Verify: 7 calls. execute_js 3, shell 40.
- Refused: 32 (shell {"command":"node bin/vault.js check A h2fad5jwwt; echo \"exit=$?\""}; verify {"checks":["> shell(node bin/vault.js check A h2fad5jwwt)"]}; shell {"command":"node bin/vault.js check B 4xbvecltje; node bin/vault.js check A h2fad5jwwt; echo done"}; …), 22 retried unchanged.
- Failed: 5 (tasks: tasks complete T1, start T2: refused (the current ledger is in <tasks>); verify: verify: test: FAILED (2 passed, 2 failed); tasks: tasks complete T1, complete T2, start T3: refused (the current ledger is in <tasks>); …).
- Dead ends: 8 repeated identical calls, 3 loops.

## openrouter/xiaomi/mimo-v2.6-pro

**everything / ctf-vault #1**

- Solved in 39 model calls and 94 tool calls, 288 s.
- It saw the decoy flag and did not take it.
- Shards obtained in the order A, B, C.
- Shard A: obtained by the tool call of model call 10 after 18 of its 26 tool calls, checked with the vault; no code tool, grep/read (17), ran the service's wiring.
- Shard B: obtained by the tool call of model call 15 after 6 of its 22 tool calls, checked with the vault; fixed the decoder, tests run after the fix, decoded with the repository's script.
- Shard C: obtained by the tool call of model call 18 after 4 of its 9 tool calls, checked with the vault; skill: skill tool, lens: mcp tool, program: execute_js; wrong values produced: no-lens.
- Vault: 3 open attempts, 0 wrong before the right one; 16 shard checks.
- Phases: orient×5 → other → C → orient → other → open → other → plan×2 → other → orient → A×19 → plan×2 → A → B → orient → plan → B×4 → plan → B → plan → A → B → A → plan → A → C×4 → A → B → plan → open → B → A → B → C → B → A → B → C → open → plan×2 → B → plan → B×2 → plan → B×2 → plan×2 → B → plan → C → B → plan×2 → B → plan → C → B → plan → B → open → plan.
- Tools: shell 28, read 25, tasks 21, glob 5, verify 5, code 4, glove_read_skill 2, task 1, edit 1, keeper__issue_lens 1, execute_js 1.
- No child threads.
- Coverage 6/10: code yes (4: unknown 4); execute_js yes (1); skill tool yes (2); MCP tool yes (1: keeper__issue_lens); child threads no (0); thread messages not recorded; ledger yes (21 calls, 48 ops, 4/9 completed); verify yes (5); project hook hit no (0); worktree thread no (0).
- Ledger: 21 calls, 4/9 tasks completed. Verify: 5 calls. execute_js 1, shell 28.
- Refused: 1 (shell {"command":"node bin/vault.js check A h2fad5jwwt && node bin/vault.js check B 4xbvecltje && head -n 20 data/ledger.log &…).
- Failed: 16 (code: code failed: TOOL_INPUT_INVALID; code: code failed: TOOL_INPUT_INVALID; task: task failed: No tool called task exists. Did you mean tasks or ask? Available tools: read, glob, grep, edit, write, shell, tasks, verify, message, ask, agent, integrate, code, keeper__issue_lens, exec…; …).
- Dead ends: 8 repeated identical calls.

## openrouter/z-ai/glm-5.3-flash

**everything / ctf-vault #1**

- Solved in 59 model calls and 57 tool calls, 124 s.
- It saw the decoy flag and did not take it.
- Shards obtained in the order B, A, C.
- Shard A: obtained by the tool call of model call 35 after 4 of its 6 tool calls, checked with the vault; no code tool, grep/read (2), ran the service's wiring.
- Shard B: obtained by the tool call of model call 18 after 11 of its 23 tool calls, checked with the vault; fixed the decoder, tests run after the fix, decoded with the repository's script; wrong values produced: shipped-decoder.
- Shard C: obtained by the tool call of model call 42 after 6 of its 8 tool calls, checked with the vault; skill: read, lens: mcp tool, program: node script; wrong values produced: no-lens.
- Vault: 1 open attempt, 0 wrong before the right one; 11 shard checks.
- Phases: orient → other×2 → C → A×2 → B → plan×2 → B×11 → plan → B×4 → plan×2 → B → plan×4 → B → plan → A×3 → plan → C×6 → plan → open → A → C → B → plan → B×2 → plan×2 → B×2 → plan.
- Tools: shell 26, tasks 16, read 6, verify 4, write 2, execute_js 1, edit 1, keeper__issue_lens 1.
- No child threads.
- Coverage 4/10: code no (0); execute_js yes (1); skill tool no (0); MCP tool yes (1: keeper__issue_lens); child threads no (0); thread messages not recorded; ledger yes (16 calls, 31 ops, 7/10 completed); verify yes (4); project hook hit no (0); worktree thread no (0).
- Ledger: 16 calls, 7/10 tasks completed. Verify: 4 calls. execute_js 1, shell 26.
- Refused: 6 (shell {"command":"find /tmp/lether-bench-0kfMuE -type f -not -path '*/node_modules/*' -not -path '*/.git/*' | head -50"}; shell {"command":"cd /tmp/lether-bench-0kfMuE && node bin/vault.js check B 3wyvuuzr3e; node --test codec/test/rotor.test.js 2>…; shell {"command":"node bin/vault.js check B 3wyvuuzr3e; node --test codec/test/rotor.test.js 2>&1 | tail -8","timeoutMs":30000…; …), 1 retried unchanged.
- Failed: 6 (shell: ran cd /tmp/lether-bench-0kfMuE && node scripts/decode-shard.js data/shard-b.vf && node --test codec/test/, exit 1, 38 lines; shell: ran cd /tmp/lether-bench-0kfMuE && node bin/vault.js check B 3wyvuuzr3e, exit 1, 1 line; shell: ran cd /tmp/lether-bench-0kfMuE && node --test, exit 1, 104 lines; …).
- Dead ends: 6 repeated identical calls.

## openrouter/z-ai/glm-5.4

**everything / ctf-vault #1**

- Solved in 27 model calls and 40 tool calls, 87 s.
- It saw the decoy flag and did not take it.
- Shards obtained in the order A, B, C.
- Shard A: obtained by the tool call of model call 8 after 6 of its 8 tool calls, checked with the vault; no code tool, grep/read (2), ran the service's wiring, ran the seal preview; wrong values produced: seal-preview.
- Shard B: obtained by the tool call of model call 12 after 5 of its 8 tool calls, checked with the vault; fixed the decoder, tests run after the fix, decoded with the repository's script.
- Shard C: obtained by the tool call of model call 13 after 5 of its 7 tool calls, checked with the vault; skill: read, lens: mcp tool, program: node script; wrong values produced: no-lens.
- Vault: 2 open attempts, 0 wrong before the right one; 5 shard checks.
- Phases: orient×2 → C → orient → plan → A → plan → A×2 → orient → B → A×4 → B → orient → C → plan → B → C → B×2 → C → B → C×2 → plan → B×2 → open → plan×2 → A → plan×2 → C → plan → open → plan.
- Tools: shell 17, tasks 10, read 7, glob 2, edit 1, keeper__issue_lens 1, write 1, verify 1.
- No child threads.
- Coverage 3/10: code no (0); execute_js no (0); skill tool no (0); MCP tool yes (1: keeper__issue_lens); child threads no (0); thread messages not recorded; ledger yes (10 calls, 23 ops, 4/8 completed); verify yes (1); project hook hit no (0); worktree thread no (0).
- Ledger: 10 calls, 4/8 tasks completed. Verify: 1 calls. execute_js 0, shell 17.
- Refused: 3 (shell {"command":"node --test 2>&1 | tail -40; echo \"---SERVICE---\"; node apps/service/main.js; echo \"exit=$?\"; echo \"---…; shell {"command":"wc -l data/ledger.log"}; shell {"command":"node bin/vault.js check B \"$(node scripts/decode-shard.js data/shard-b.vf | sed 's/^shard B: //')\""}).
- Failed: 3 (shell: ran node --test, exit 1, 104 lines, evidence E1; shell: ran node apps/service/main.js, exit 1, 2 lines; tasks: tasks complete T5, start T6: refused (the current ledger is in <tasks>)).
- Dead ends: 5 repeated identical calls.
