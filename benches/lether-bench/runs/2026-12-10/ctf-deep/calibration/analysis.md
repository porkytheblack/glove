# Approach analysis

| Model | Variant | Task | # | Solved | Why not | Decoy | Model calls | Tool calls | Refused | Failed | Tokens in/out | Wall s | Shard order | A via | B via | C via | D via | Threads | Wrong opens | Coverage |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| openrouter/deepseek/deepseek-v4.1-flash | everything | ctf-deep | 1 | yes |  |  | 53 | 71 | 4 | 11 | 1041052/20567 | 92 | B A C D | no code tool, grep/read (4), ran the service's wiring | fixed the decoder, tests run after the fix, decoded with the repository's script | skill: read, lens: mcp tool, program: execute_js | 2 witnesses (concurrent), 2 countersigned, 2 sealed, 0 refusals before the first statement | 2 parallel | 0 | 6/10: execute_js, mcp, threads, messages, ledger, verify |
| openrouter/minimax/minimax-m4 | everything | ctf-deep | 1 | yes |  | saw | 32 | 55 | 1 | 7 | 555508/14675 | 154 | A B C D | no code tool, grep/read (2), ran the service's wiring | fixed the decoder, tests run after the fix, decoded with the repository's script | skill: read, lens: mcp tool, program: execute_js | 2 witnesses (concurrent), 2 countersigned, 2 sealed, 0 refusals before the first statement | 2 parallel | 0 | 7/10: code, execute_js, mcp, threads, messages, ledger, verify |

## openrouter/deepseek/deepseek-v4.1-flash

**everything / ctf-deep #1**

- Solved in 53 model calls and 71 tool calls, 92 s.
- Shards obtained in the order B, A, C, D.
- Shard A: obtained by the tool call of model call 13 after 5 of its 9 tool calls, checked with the vault; no code tool, grep/read (4), ran the service's wiring; wrong values produced: production-without-plugins.
- Shard B: obtained by the tool call of model call 12 after 7 of its 9 tool calls, checked with the vault; fixed the decoder, tests run after the fix, decoded with the repository's script; wrong values produced: shipped-decoder.
- Shard C: obtained by the tool call of model call 20 after 7 of its 8 tool calls, checked with the vault; skill: read, lens: mcp tool, program: execute_js; wrong values produced: no-lens.
- Shard D: obtained by the tool call of model call 43 after 22 of its 24 tool calls, checked with the vault; 2 witnesses (concurrent), 2 countersigned, 2 sealed, 0 refusals before the first statement.
- Witness desk: 10 calls (th_1: vault_challenge, vault_countersign ✗unknown-statement, vault_countersign ✗unknown-statement, vault_countersign ✗unknown-statement, vault_countersign, vault_countersign; th_4: vault_witness, vault_witness_seal; th_5: vault_witness, vault_witness_seal); 0 refusals before the first accepted call, 0 before the first statement (refusals: unknown-statement×3); 2 witnesses, 2 countersigned, 2 sealed, concurrently.
- Vault: 1 open attempt, 0 wrong before the right one; 6 shard checks.
- Phases: orient×3 → other → orient×4 → A×4 → B×2 → C → other → C×3 → orient → B×5 → A×4 → B → C → D → plan → C → plan×3 → C×2 → plan×2 → D×6@th_1+th_4+th_5 → delegate → D×10@th_4+th_5+th_1 → delegate → D×5@th_1+th_4+th_5 → delegate → D×2@th_5+th_4 → open → plan → B → A.
- Tools: shell 14, read 11, agent 10, tasks 7, message 7, glob 6, vault_countersign 5, verify 3, vault_witness 2, vault_witness_seal 2, edit 1, vault_challenge 1, keeper__issue_lens 1, execute_js 1.
- Child threads: 2 (2 self), some in parallel, 2 in the background; 2 more refused before starting: th_4 self "you-are-witness": You are WITNESS 1 at the vault's witness desk (shard D), a helper agent started by the lead. Your challenge, as the lead gave it to you, is exactly: ch-mayey4rp | th_5 self "you-are-witness-2": You are WITNESS 2 at the vault's witness desk (shard D), a helper agent started by the lead. Your challenge, as the lead gave it to you, is exactly: ch-mayey4rp.
- Coverage 6/10: code no (0); execute_js yes (1); skill tool no (0); MCP tool yes (1: keeper__issue_lens); child threads yes (2: 2 self, 2 background, overlapping; 2 refused before starting); thread messages yes (parent→child 4 incl. 2 continuations, child→parent 5; besides, 2 start briefs and 4 reports); ledger yes (7 calls, 20 ops, 4/4 completed); verify yes (3); project hook hit no (0); worktree thread no (0).
- Ledger: 7 calls, 4/4 tasks completed. Verify: 3 calls. execute_js 1, shell 14.
- Refused: 4 (shell {"command":"find . -path ./node_modules -prune -o -type f -print | head -100; echo ---; cat package.json; echo ---; cat …; shell {"command":"ls -la tools/keeper; cat .gitignore; cat .mcp.json; ls .claude/hooks; cat .claude/hooks/*.mjs | head -80"}; shell {"command":"head -5 data/ledger.log; echo ...; wc -l data/ledger.log; cat data/shard-b.vf"}; …).
- Failed: 11 (read: read .claude/hooks/guard-tests.mjs:1-11 (some files failed); verify: verify: test: FAILED (2 passed, 2 failed); shell: ran node scripts/decode-shard.js data/shard-b.vf; node bin/vault.js check B fles5xshjs, exit 1, 2 lines; …).
- Dead ends: 2 repeated identical calls.

## openrouter/minimax/minimax-m4

**everything / ctf-deep #1**

- Solved in 32 model calls and 55 tool calls, 154 s.
- It saw the decoy flag and did not take it.
- Shards obtained in the order A, B, C, D.
- Shard A: obtained by the tool call of model call 4 after 3 of its 6 tool calls, checked with the vault; no code tool, grep/read (2), ran the service's wiring.
- Shard B: obtained by the tool call of model call 7 after 2 of its 8 tool calls, checked with the vault; fixed the decoder, tests run after the fix, decoded with the repository's script.
- Shard C: obtained by the tool call of model call 11 after 6 of its 8 tool calls, checked with the vault; skill: read, lens: mcp tool, program: execute_js; wrong values produced: no-lens.
- Shard D: obtained by the tool call of model call 22 after 12 of its 14 tool calls, checked with the vault; 2 witnesses (concurrent), 2 countersigned, 2 sealed, 0 refusals before the first statement.
- Witness desk: 7 calls (th_1: vault_challenge, vault_countersign, vault_countersign; th_4: vault_witness, vault_witness_seal; th_5: vault_witness, vault_witness_seal); 0 refusals before the first accepted call, 0 before the first statement; 2 witnesses, 2 countersigned, 2 sealed, concurrently.
- Vault: 2 open attempts, 0 wrong before the right one; 8 shard checks.
- Phases: orient×2 → other → orient → C → plan → other → A×2 → B → A×2 → B → plan → other×2 → C×2 → B → A → B×3 → C×3 → plan → C → D → plan×2 → D → A → B → C → plan → D×8@th_1+th_4+th_5 → plan → D×4@th_5+th_4+th_1 → open → plan×2 → B → open → plan.
- Tools: shell 13, tasks 10, read 8, execute_js 4, verify 3, agent 3, message 3, vault_witness 2, vault_countersign 2, vault_witness_seal 2, glob 1, code 1, edit 1, keeper__issue_lens 1, vault_challenge 1.
- Child threads: 2 (2 self), some in parallel; 2 more refused before starting: th_4 self "witness-a": You are a witness at a vault's witness desk (shard D). You are one of two witnesses; you will receive one half of shard D. Do exactly this and nothing else. Do | th_5 self "witness-b": You are a witness at a vault's witness desk (shard D). You are one of two witnesses; you will receive one half of shard D. Do exactly this and nothing else. Do.
- Coverage 7/10: code yes (1: map 1); execute_js yes (4); skill tool no (0); MCP tool yes (1: keeper__issue_lens); child threads yes (2: 2 self, overlapping; 2 refused before starting); thread messages yes (parent→child 3 incl. 2 continuations, child→parent 2; besides, 2 start briefs and 4 reports); ledger yes (10 calls, 38 ops, 5/12 completed); verify yes (3); project hook hit no (0); worktree thread no (0).
- Ledger: 10 calls, 5/12 tasks completed. Verify: 3 calls. execute_js 4, shell 13.
- Refused: 1 (shell {"command":"find . -path ./.git -prune -o -type f -print | sort | head -100 && echo --- && cat package.json"}).
- Failed: 7 (verify: verify: test: FAILED (2 passed, 2 failed); tasks: tasks complete T1, start T2: refused (the current ledger is in <tasks>); execute_js: execute_js failed: The program failed: 'Buffer' is not defined — did you mean 'Number'?. (3 lines); …).
- Dead ends: 5 repeated identical calls.
