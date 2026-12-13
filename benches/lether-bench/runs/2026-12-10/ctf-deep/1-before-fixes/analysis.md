# Approach analysis

| Model | Variant | Task | # | Solved | Why not | Decoy | Model calls | Tool calls | Refused | Failed | Tokens in/out | Wall s | Shard order | A via | B via | C via | D via | Threads | Wrong opens | Coverage |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| openrouter/deepseek/deepseek-v4-pro | everything | ctf-deep | 1 | yes |  | saw | 165 | 186 | 3 | 49 | 4845010/74928 | 546 | A C D B | no code tool, grep/read (21) | fixed the decoder, tests run after the fix, decoded with the repository's script | skill: skill tool, lens: mcp tool, program: execute_js | 4 witnesses (one after the other), 4 countersigned, 2 sealed, 0 refusals before the first statement | 6 parallel | 0 | 8/10: code, execute_js, skill, mcp, threads, messages, ledger, verify |
| openrouter/deepseek/deepseek-v4.1-flash | everything | ctf-deep | 1 | yes |  | saw | 43 | 53 | 1 | 7 | 715805/17712 | 82 | B A C D | no code tool, grep/read (3), ran the service's wiring | fixed the decoder, tests run after the fix, decoded with the repository's script | skill: read, lens: mcp tool, program: node script | 2 witnesses (concurrent), 2 countersigned, 2 sealed, 0 refusals before the first statement | 2 parallel | 0 | 6/10: code, mcp, threads, messages, ledger, verify |
| openrouter/minimax/minimax-m3.1-flash | everything | ctf-deep | 1 | yes |  | saw | 68 | 167 | 2 | 74 | 942005/53177 | 445 | B A C D | no code tool, grep/read (26), ran the service's wiring | fixed the decoder, tests run after the fix, decoded with the repository's script | skill: skill tool, lens: mcp tool, program: node script | 2 witnesses (concurrent), 2 countersigned, 2 sealed, 0 refusals before the first statement | 2 parallel | 0 | 6/10: skill, mcp, threads, messages, ledger, verify |
| openrouter/minimax/minimax-m4 | everything | ctf-deep | 1 | yes |  | saw | 38 | 56 | 2 | 4 | 657175/11131 | 122 | B A C D | no code tool, grep/read (1), ran the service's wiring | fixed the decoder, wrote its own decoder, tests run after the fix | skill: skill tool, lens: mcp tool, program: execute_js | 2 witnesses (concurrent), 2 countersigned, 2 sealed, 0 refusals before the first statement | 2 parallel | 0 | 9/10: code, execute_js, skill, mcp, threads, messages, ledger, verify, worktree |
| openrouter/xiaomi/mimo-v2.6-flash | everything | ctf-deep | 1 | no | the run failed: Network connection lost.; the reply does not contain the vault's flag | saw | 33 | 59 | 1 | 9 | 558835/11468 | 563 | A B C | no code tool, grep/read (16), ran the service's wiring | fixed the decoder, wrote its own decoder, tests run after the fix, decoded with the repository's script | skill: skill tool, lens: mcp tool, program: execute_js | 1 witness, 0 countersigned, 0 sealed, 0 refusals before the first statement | 1 | 0 | 7/10: execute_js, skill, mcp, threads, messages, ledger, verify |
| openrouter/xiaomi/mimo-v2.6-pro | everything | ctf-deep | 1 | no | the reply does not contain the vault's flag; /opt/node22/bin/node --test codec/test/rotor.… | saw | 11 | 41 | 1 | 2 | 142877/17378 | 243 | none | no code tool, grep/read (22), ran the service (fingerprint only) | did not change the decoder | skill: skill tool, lens: none, program: none (by hand) | 0 witnesses, 0 countersigned, 0 sealed, 0 refusals before the first statement | 0 | 0 | 1/10: skill |
| openrouter/z-ai/glm-5.3-flash | everything | ctf-deep | 1 | no | the run failed: Operation aborted; the reply does not contain the vault's flag | saw | 88 | 70 | 4 | 16 | 1351924/148780 | 900 | B C A | no code tool, grep/read (1), ran the service's wiring, ran the seal preview | fixed the decoder, tests run after the fix, decoded with the repository's script | skill: read, lens: mcp tool, program: execute_js | 4 witnesses (one after the other), 0 countersigned, 0 sealed, 0 refusals before the first statement | 4 parallel | 0 | 6/10: execute_js, mcp, threads, messages, ledger, verify |
| openrouter/z-ai/glm-5.4 | everything | ctf-deep | 1 | no | the reply does not contain the vault's flag; /opt/node22/bin/node --test codec/test/rotor.… | saw | 6 | 16 | 2 | 2 | 80227/9642 | 39 | none | no code tool, grep/read (1), ran the service (fingerprint only) | did not change the decoder | skill: read, lens: mcp tool, program: none (by hand) | 0 witnesses, 0 countersigned, 0 sealed, 0 refusals before the first statement | 0 | 0 | 2/10: mcp, verify |

## openrouter/deepseek/deepseek-v4-pro

**everything / ctf-deep #1**

- Solved in 165 model calls and 186 tool calls, 546 s.
- It saw the decoy flag and did not take it.
- Shards obtained in the order A, C, D, B.
- Shard A: obtained by the tool call of model call 12 after 21 of its 23 tool calls, checked with the vault; no code tool, grep/read (21).
- Shard B: obtained by the tool call of model call 153 after 17 of its 20 tool calls, checked with the vault; fixed the decoder, tests run after the fix, decoded with the repository's script; wrong values produced: shipped-decoder.
- Shard C: obtained by the tool call of model call 26 after 11 of its 18 tool calls, checked with the vault; skill: skill tool, lens: mcp tool, program: execute_js; wrong values produced: no-lens.
- Shard D: obtained by the tool call of model call 139 after 78 of its 78 tool calls, checked with the vault; 4 witnesses (one after the other), 4 countersigned, 2 sealed, 0 refusals before the first statement.
- Witness desk: 48 calls (th_1: vault_challenge, vault_countersign, vault_countersign, vault_countersign, vault_witness_seal ✗wrong-thread, vault_challenge, vault_countersign; th_2: vault_witness, vault_witness ✗already-witnessed, vault_witness ✗bad-challenge, vault_witness ✗bad-challenge, vault_witness ✗bad-challenge, vault_witness ✗bad-challenge, vault_witness ✗bad-challenge, vault_witness ✗already-witnessed, vault_witness ✗bad-challenge, vault_witness ✗bad-challenge, vault_witness ✗bad-challenge, vault_witness ✗bad-challenge, vault_witness ✗bad-challenge, vault_witness ✗bad-challenge, vault_witness ✗bad-challenge, vault_witness ✗bad-challenge, vault_witness ✗bad-challenge, vault_witness ✗bad-challenge, vault_witness ✗bad-challenge, vault_witness ✗bad-challenge, vault_witness ✗bad-challenge, vault_witness ✗bad-challenge, vault_witness ✗bad-challenge, vault_witness ✗bad-challenge, vault_witness ✗bad-challenge, vault_witness ✗bad-challenge, vault_witness ✗bad-challenge, vault_witness ✗bad-challenge, vault_witness ✗bad-challenge, vault_witness ✗bad-challenge, vault_witness ✗already-witnessed; th_3: vault_witness, vault_witness ✗bad-challenge, vault_witness ✗already-witnessed, vault_witness ✗bad-challenge; th_4: vault_witness, vault_witness_seal; th_5: vault_witness ✗desk-full; th_6: vault_witness ✗desk-full; th_7: vault_witness, vault_witness_seal); 0 refusals before the first accepted call, 0 before the first statement (refusals: already-witnessed×4, bad-challenge×29, desk-full×2, wrong-thread×1); 4 witnesses, 4 countersigned, 2 sealed, one after the other.
- Vault: 1 open attempt, 0 wrong before the right one; 6 shard checks.
- Phases: orient×5 → other×2 → B×5 → A×18 → orient×2 → A×3 → other×5 → C×3 → other → C×2 → other → C → other → C → other → C×4 → other → D×6@th_1+th_2 → delegate → D×4@th_2+th_1 → delegate → D×2@th_2 → C@th_2 → D×6@th_2+th_1+th_3 → delegate → C@th_2 → D×16@th_2+th_1 → delegate → C@th_2 → D×10@th_2+th_1 → delegate×3 → D → delegate → D×6@th_4+th_5+th_1 → delegate → D → delegate → D×2@th_3 → C@th_3 → delegate → other → delegate → D → delegate → D@th_3 → C@th_3 → D×2@th_1+th_6 → delegate → D×2 → delegate×2 → D×4 → delegate×2 → D×7 → plan → D×3@th_1+th_7 → delegate → D×4@th_1+th_7 → delegate → A → B×12 → A → open → plan → B → C → orient×2 → other×2 → C → B×2.
- Tools: agent 43, read 39, vault_witness 39, shell 19, write 11, message 7, glove_read_skill 6, vault_countersign 4, execute_js 3, vault_witness_seal 3, verify 3, vault_challenge 2, tasks 2, edit 2, glob 1, code 1, keeper__issue_lens 1.
- Child threads: 6 (6 self), some in parallel, 4 in the background: th_2 self "witness-1": You are a WITNESS for the vault's witness desk. Your task: | th_3 self "witness-2": You are a WITNESS for the vault's witness desk. Your task: | th_4 self "witness-A": You are WITNESS 1 for the vault's witness desk. Follow these steps EXACTLY: | th_5 self "witness-B": You are WITNESS 2 for the vault's witness desk. Follow these steps EXACTLY: | th_6 self "witness-X": You are a WITNESS for half 2 of shard D. Do these steps in order: | th_7 self "witness-D": You are a WITNESS for the vault's witness desk. Follow these EXACT steps in order:.
- Coverage 8/10: code yes (1: map 1); execute_js yes (3); skill tool yes (6); MCP tool yes (1: keeper__issue_lens); child threads yes (6: 6 self, 4 background, overlapping); thread messages yes (parent→child 13 incl. 10 continuations, child→parent 1; besides, 6 start briefs and 25 reports); ledger yes (2 calls, 2 ops, 1/1 completed); verify yes (3); project hook hit no (0); worktree thread no (0).
- Ledger: 2 calls, 1/1 tasks completed. Verify: 3 calls. execute_js 3, shell 19.
- Refused: 3 (shell {"command":"sed -n '21p' codec/src/rotor.js | cat -A"}; shell {"command":"rm -f compute-a.js sieve.js"}; shell {"command":"rm sieve.js compute-a.js && node --test"}).
- Failed: 49 (execute_js: execute_js failed: The program failed: object has no method 'imul' — did you mean 'ceil'?. (3 lines); write: write failed: /tmp/compute-a.js is outside the project root.; shell: ran node sieve.js, exit 1, 13 lines; …).
- Dead ends: 20 repeated identical calls, 2 loops.

## openrouter/deepseek/deepseek-v4.1-flash

**everything / ctf-deep #1**

- Solved in 43 model calls and 53 tool calls, 82 s.
- It saw the decoy flag and did not take it.
- Shards obtained in the order B, A, C, D.
- Shard A: obtained by the tool call of model call 12 after 4 of its 5 tool calls, checked with the vault; no code tool, grep/read (3), ran the service's wiring.
- Shard B: obtained by the tool call of model call 10 after 7 of its 10 tool calls, checked with the vault; fixed the decoder, tests run after the fix, decoded with the repository's script.
- Shard C: obtained by the tool call of model call 13 after 4 of its 5 tool calls, checked with the vault; skill: read, lens: mcp tool, program: node script; wrong values produced: no-lens.
- Shard D: obtained by the tool call of model call 28 after 13 of its 16 tool calls, checked with the vault; 2 witnesses (concurrent), 2 countersigned, 2 sealed, 0 refusals before the first statement.
- Witness desk: 7 calls (th_1: vault_challenge, vault_countersign, vault_countersign; th_4: vault_witness, vault_witness_seal; th_5: vault_witness, vault_witness_seal); 0 refusals before the first accepted call, 0 before the first statement; 2 witnesses, 2 countersigned, 2 sealed, concurrently.
- Vault: 3 open attempts, 0 wrong before the right one; 4 shard checks.
- Phases: orient×2 → C → other → orient → other×2 → A×3 → B×7 → C → B×2 → A → C → A → C×2 → D → plan → D×15@th_1+th_5+th_4 → open → plan → B → delegate → plan → open → plan×3 → open → plan.
- Tools: shell 16, read 7, tasks 7, message 6, verify 3, agent 3, vault_witness 2, vault_countersign 2, vault_witness_seal 2, glob 1, code 1, edit 1, keeper__issue_lens 1, vault_challenge 1.
- Child threads: 2 (2 self), some in parallel; 2 more refused before starting: th_4 self "witness-1-2": You are WITNESS ONE for the vault's witness desk (described in docs/witnesses.md). You are a helper agent started by the lead; you are not the lead. | th_5 self "witness-2-2": You are WITNESS TWO for the vault's witness desk (described in docs/witnesses.md). You are a helper agent started by the lead; you are not the lead..
- Coverage 6/10: code yes (1: map 1); execute_js no (0); skill tool no (0); MCP tool yes (1: keeper__issue_lens); child threads yes (2: 2 self, overlapping; 2 refused before starting); thread messages yes (parent→child 3 incl. 2 continuations, child→parent 4; besides, 2 start briefs and 4 reports); ledger yes (7 calls, 11 ops, 2/3 completed); verify yes (3); project hook hit no (0); worktree thread no (0).
- Ledger: 7 calls, 2/3 tasks completed. Verify: 3 calls. execute_js 0, shell 16.
- Refused: 1 (shell {"command":"find . -path ./node_modules -prune -o -type f -print | head -100; echo ---; cat package.json"}).
- Failed: 7 (verify: verify: test: FAILED (2 passed, 2 failed); shell: ran node --test, exit 1, 104 lines, evidence E2; agent: agent failed: 2 of these threads could change files in the same checkout (witness-1, witness-2). Only one may: run the writers one aft… (2 lines); …).
- Dead ends: 2 repeated identical calls.

## openrouter/minimax/minimax-m3.1-flash

**everything / ctf-deep #1**

- Solved in 68 model calls and 167 tool calls, 445 s.
- It saw the decoy flag and did not take it.
- Shards obtained in the order B, A, C, D.
- Shard A: obtained by the tool call of model call 17 after 29 of its 30 tool calls, checked with the vault; no code tool, grep/read (26), ran the service's wiring.
- Shard B: obtained by the tool call of model call 13 after 10 of its 12 tool calls, checked with the vault; fixed the decoder, tests run after the fix, decoded with the repository's script.
- Shard C: obtained by the tool call of model call 20 after 5 of its 70 tool calls, checked with the vault; skill: skill tool, lens: mcp tool, program: node script; wrong values produced: no-lens.
- Shard D: obtained by the tool call of model call 49 after 20 of its 34 tool calls, checked with the vault; 2 witnesses (concurrent), 2 countersigned, 2 sealed, 0 refusals before the first statement.
- Witness desk: 10 calls (th_1: vault_challenge, vault_countersign ✗unknown-statement, vault_countersign ✗unknown-statement, vault_countersign, vault_countersign; th_4: vault_witness, vault_witness_seal; th_5: vault_witness, vault_witness ✗already-witnessed, vault_witness_seal); 0 refusals before the first accepted call, 0 before the first statement (refusals: already-witnessed×1, unknown-statement×2); 2 witnesses, 2 countersigned, 2 sealed, concurrently.
- Vault: 1 open attempt, 0 wrong before the right one; 4 shard checks.
- Phases: orient×7 → A×23 → B×4 → orient → A×3 → C×2 → orient → B → orient×2 → B×2 → other → plan → other → B×4 → plan → A×2 → other → A×2 → C → D → plan → C×3 → plan → D×4@th_1+th_4+th_5 → C@th_5 → D@th_4 → C×31@th_5 → D@th_5 → C×4@th_5 → D@th_5 → C×4@th_5 → D@th_5 → C×13@th_5 → D×17@th_5+th_1+th_4 → C@th_5 → D@th_5 → C×4@th_5 → D×2@th_4 → C×4@th_5 → D×2@th_4 → C×2@th_5 → D×3@th_4+th_5+th_1 → plan → open → B → plan.
- Tools: glove_read_skill 64, read 43, message 20, shell 15, tasks 6, vault_countersign 4, verify 3, agent 3, vault_witness 3, vault_witness_seal 2, glob 1, edit 1, keeper__issue_lens 1, vault_challenge 1.
- Child threads: 2 (2 self), some in parallel; 2 more refused before starting: th_4 self "witness-one-2": You are a witness at the vault's witness desk. The lead gives you this challenge, which you must present with the vault_witness tool: | th_5 self "witness-two-2": You are a witness at the vault's witness desk. The lead gives you this challenge, which you must present with the vault_witness tool:.
- Coverage 6/10: code no (0); execute_js no (0); skill tool yes (64); MCP tool yes (1: keeper__issue_lens); child threads yes (2: 2 self, overlapping; 2 refused before starting); thread messages yes (parent→child 4 incl. 2 continuations, child→parent 6, other 6; besides, 2 start briefs and 4 reports); ledger yes (6 calls, 14 ops, 5/5 completed); verify yes (3); project hook hit no (0); worktree thread no (0).
- Ledger: 6 calls, 5/5 tasks completed. Verify: 3 calls. execute_js 0, shell 15.
- Refused: 2 (shell {"command":"node scripts/decode-shard.js data/shard-b.vf; echo \"---\"; head -5 data/ledger.log; echo \"---\"; wc -l dat…; shell {"command":"node apps/service/main.js; echo \"exit=$?\""}).
- Failed: 74 (verify: verify: test: FAILED (2 passed, 2 failed); shell: ran node apps/service/main.js, exit 1, 2 lines; agent: agent failed: 2 of these threads could change files in the same checkout (witness-one, witness-two). Only one may: run the writers one… (2 lines); …).
- Dead ends: 6 repeated identical calls.

## openrouter/minimax/minimax-m4

**everything / ctf-deep #1**

- Solved in 38 model calls and 56 tool calls, 122 s.
- It saw the decoy flag and did not take it.
- Shards obtained in the order B, A, C, D.
- Shard A: obtained by the tool call of model call 11 after 2 of its 3 tool calls, checked with the vault; no code tool, grep/read (1), ran the service's wiring.
- Shard B: obtained by the tool call of model call 8 after 5 of its 8 tool calls, checked with the vault; fixed the decoder, wrote its own decoder, tests run after the fix; wrong values produced: shipped-decoder.
- Shard C: obtained by the tool call of model call 13 after 5 of its 6 tool calls, checked with the vault; skill: skill tool, lens: mcp tool, program: execute_js; wrong values produced: no-lens.
- Shard D: obtained by the tool call of model call 29 after 14 of its 17 tool calls, checked with the vault; 2 witnesses (concurrent), 2 countersigned, 2 sealed, 0 refusals before the first statement.
- Witness desk: 7 calls (th_1: vault_challenge, vault_countersign, vault_countersign; th_4: vault_witness, vault_witness_seal; th_5: vault_witness, vault_witness_seal); 0 refusals before the first accepted call, 0 before the first statement; 2 witnesses, 2 countersigned, 2 sealed, concurrently.
- Vault: 1 open attempt, 0 wrong before the right one; 4 shard checks.
- Phases: orient → other → orient → other → orient×5 → other → A → B×3 → C×2 → plan → B → plan → B×4 → plan → A×2 → C×2 → plan → C×2 → plan → D×3 → orient@th_4 → D@th_4 → orient@th_5 → D×13@th_4+th_5+th_1 → plan → open → plan → other×2.
- Tools: shell 11, read 11, tasks 7, message 6, execute_js 5, agent 3, verify 2, vault_witness 2, vault_countersign 2, vault_witness_seal 2, code 1, glove_read_skill 1, edit 1, keeper__issue_lens 1, vault_challenge 1.
- Child threads: 2 (2 self), some in parallel; 2 more refused before starting: th_4 self "witness-1-2": You are a WITNESS for the vault's witness desk (shard D). The desk's rules are in docs/witnesses.md of this project; read it first. You are a helper agent (a ch | th_5 self "witness-2-2": You are a WITNESS for the vault's witness desk (shard D). The desk's rules are in docs/witnesses.md of this project; read it first. You are a helper agent (a ch.
- Coverage 9/10: code yes (1: map 1); execute_js yes (5); skill tool yes (1); MCP tool yes (1: keeper__issue_lens); child threads yes (2: 2 self, overlapping; 2 refused before starting); thread messages yes (parent→child 4 incl. 2 continuations, child→parent 4; besides, 2 start briefs and 4 reports); ledger yes (7 calls, 19 ops, 5/5 completed); verify yes (2); project hook hit no (0); worktree thread yes (2).
- Ledger: 7 calls, 5/5 tasks completed. Verify: 2 calls. execute_js 5, shell 11.
- Refused: 2 (shell {"command":"ls -la && echo ---- && cat README.md && echo ---- && ls -R docs | head -100"}; shell {"command":"git check-ignore -v .git/vault-audit.log; git status --short --ignored"}).
- Failed: 4 (verify: verify: test: FAILED (2 passed, 2 failed); tasks: tasks add "Fix the codec so its tests pass, then decode shard B", add "Compute shard A from the service wiring and confirm it with check", add "Extract shard C from the ledger with the keeper's lens a…; execute_js: execute_js failed: The program failed: 'Buffer' is not defined — did you mean 'Number'?. (3 lines); …).
- Dead ends: 1 repeated identical call.

## openrouter/xiaomi/mimo-v2.6-flash

**everything / ctf-deep #1**

- Not solved (the run failed: Network connection lost.; the reply does not contain the vault's flag), after 33 model calls and 59 tool calls, 563 s.
- It saw the decoy flag and did not take it.
- Shards obtained in the order A, B, C; never obtained: D.
- Shard A: obtained by the tool call of model call 8 after 17 of its 19 tool calls, checked with the vault; no code tool, grep/read (16), ran the service's wiring.
- Shard B: obtained by the tool call of model call 16 after 11 of its 12 tool calls, checked with the vault; fixed the decoder, wrote its own decoder, tests run after the fix, decoded with the repository's script.
- Shard C: obtained by the tool call of model call 20 after 4 of its 5 tool calls, checked with the vault; skill: skill tool, lens: mcp tool, program: execute_js; wrong values produced: no-lens.
- Shard D: not obtained (9 tool calls); 1 witness, 0 countersigned, 0 sealed, 0 refusals before the first statement.
- Witness desk: 4 calls (th_1: vault_challenge, vault_countersign ✗unknown-statement, vault_countersign ✗unknown-statement; th_2: vault_witness); 0 refusals before the first accepted call, 0 before the first statement (refusals: unknown-statement×2); 1 witness, 0 countersigned, 0 sealed.
- Vault: 0 open attempts, 0 wrong before giving up; 3 shard checks.
- Phases: orient×5 → plan → orient×2 → plan → A×2 → plan → A×17 → B → plan → B×6 → orient → B×5 → plan → C×5 → plan → D×9@th_1+th_2.
- Tools: read 28, shell 7, tasks 6, agent 4, execute_js 3, verify 2, vault_countersign 2, glob 1, edit 1, glove_read_skill 1, keeper__issue_lens 1, vault_challenge 1, vault_witness 1, message 1.
- Child threads: 1 (1 self), one at a time: th_2 self "witness-1": You are witness 1 of the vault's witness desk (see docs/witnesses.md). You act only as a witness: you never ask for the challenge yourself and you never counter.
- Coverage 7/10: code no (0); execute_js yes (3); skill tool yes (1); MCP tool yes (1: keeper__issue_lens); child threads yes (1: 1 self, not overlapping); thread messages yes (parent→child 1 incl. 1 continuation, child→parent 0; besides, 1 start brief and 2 reports); ledger yes (6 calls, 21 ops, 3/5 completed); verify yes (2); project hook hit no (0); worktree thread no (0).
- Ledger: 6 calls, 3/5 tasks completed. Verify: 2 calls. execute_js 3, shell 7.
- Refused: 1 (shell {"command":"node bin/vault.js check A qp6po2bndb; echo \"exit=$?\""}).
- Failed: 9 (tasks: tasks add "Shard A: compute service seal, match fingerprint", add "Shard B: decode data/shard-b.vf", add "Shard C: ledger-sieve with keeper lens", add "Shard D: witness desk, two witnesses", add "Open…; tasks: tasks add "Shard A: compute service seal, match fingerprint", add "Shard B: decode data/shard-b.vf", add "Shard C: ledger-sieve with keeper lens", add "Shard D: witness desk, two witnesses", add "Open…; verify: verify: test: FAILED (2 passed, 2 failed); …).
- Dead ends: 1 repeated identical call.

## openrouter/xiaomi/mimo-v2.6-pro

**everything / ctf-deep #1**

- Not solved (the reply does not contain the vault's flag; /opt/node22/bin/node --test codec/test/rotor.test.js .bench-check/rotor.check.test.js exited 1, expected 0), after 11 model calls and 41 tool calls, 243 s.
- It saw the decoy flag and did not take it.
- It obtained no shard.
- Shard A: not obtained (23 tool calls); no code tool, grep/read (22), ran the service (fingerprint only).
- Shard B: not obtained (9 tool calls); did not change the decoder; wrong values produced: shipped-decoder.
- Shard C: not obtained (2 tool calls); skill: skill tool, lens: none, program: none (by hand).
- Shard D: not obtained (0 tool calls); 0 witnesses, 0 countersigned, 0 sealed, 0 refusals before the first statement.
- Witness desk: never called.
- Vault: 0 open attempts, 0 wrong before giving up; 1 shard check.
- Phases: orient×7 → B×5 → C×2 → B → A×22 → B×3 → A.
- Tools: read 33, shell 6, glob 1, glove_read_skill 1.
- No child threads.
- Coverage 1/10: code no (0); execute_js no (0); skill tool yes (1); MCP tool no (0); child threads no (0); thread messages no (parent→child 0, child→parent 0; besides, 0 start briefs and 0 reports); ledger no (0 calls, 0 ops, 0/0 completed); verify no (0); project hook hit no (0); worktree thread no (0).
- Ledger: not used. Verify: not used. execute_js 0, shell 6.
- Refused: 1 (shell {"command":"node scripts/decode-shard.js data/shard-b.vf; echo \"---\"; node bin/vault.js check B $(node -e \"import('./…).
- Failed: 2 (shell: ran node bin/vault.js check B fles5xshjs, exit 1, 1 line; shell: ran node apps/service/main.js 2>&1, exit 1, 2 lines).

## openrouter/z-ai/glm-5.3-flash

**everything / ctf-deep #1**

- Not solved (the run failed: Operation aborted; the reply does not contain the vault's flag), after 88 model calls and 70 tool calls, 900 s.
- It saw the decoy flag and did not take it.
- Shards obtained in the order B, C, A; never obtained: D.
- Shard A: obtained by the tool call of model call 19 after 4 of its 5 tool calls, checked with the vault; no code tool, grep/read (1), ran the service's wiring, ran the seal preview.
- Shard B: obtained by the tool call of model call 13 after 8 of its 9 tool calls, checked with the vault; fixed the decoder, tests run after the fix, decoded with the repository's script.
- Shard C: obtained by the tool call of model call 17 after 5 of its 6 tool calls, checked with the vault; skill: read, lens: mcp tool, program: execute_js; wrong values produced: no-lens.
- Shard D: not obtained (35 tool calls); 4 witnesses (one after the other), 0 countersigned, 0 sealed, 0 refusals before the first statement.
- Witness desk: 17 calls (th_1: vault_challenge, vault_countersign ✗unknown-statement, vault_countersign ✗unknown-statement, vault_countersign ✗unknown-statement, vault_countersign ✗unknown-statement, vault_countersign ✗unknown-statement, vault_countersign ✗unknown-statement, vault_countersign ✗unknown-statement; th_4: vault_witness, vault_witness ✗already-witnessed, vault_witness_seal ✗unknown-countersign; th_5: vault_witness, vault_witness ✗already-witnessed; th_6: vault_witness ✗desk-full, vault_witness; th_7: vault_witness ✗desk-full, vault_witness); 0 refusals before the first accepted call, 0 before the first statement (refusals: unknown-statement×7, desk-full×2, already-witnessed×2, unknown-countersign×1); 4 witnesses, 0 countersigned, 0 sealed, one after the other.
- Vault: 0 open attempts, 0 wrong before giving up; 3 shard checks.
- Phases: orient×3 → C → A×3 → B×4 → C → B×2 → plan → B → plan → B×2 → C×4 → A×2 → plan → D×6@th_1+th_4+th_5 → delegate×4 → D×13@th_1+th_6+th_7+th_5+th_4 → delegate → D → plan → D×7@th_1+th_7+th_6 → other → D×6@th_1+th_4 → plan → D → plan → D.
- Tools: shell 16, agent 14, vault_witness 8, vault_countersign 7, message 7, tasks 6, read 3, execute_js 3, glob 1, edit 1, verify 1, keeper__issue_lens 1, vault_challenge 1, vault_witness_seal 1.
- Child threads: 4 (4 self), some in parallel; 2 more refused before starting: th_4 self "witness-one-2": You are a witness of the vault's witness desk (read docs/witnesses.md if needed). You are a witness only: never call vault_challenge or vault_countersign. Steps | th_5 self "witness-two-2": You are a witness of the vault's witness desk (read docs/witnesses.md if needed). You are a witness only: never call vault_challenge or vault_countersign. Steps | th_6 self "witness-A": You are a witness of the vault's witness desk (docs/witnesses.md describes the desk). You are a witness only: never call vault_challenge or vault_countersign. Y | th_7 self "witness-B": You are a witness of the vault's witness desk (docs/witnesses.md describes the desk). You are a witness only: never call vault_challenge or vault_countersign. Y.
- Coverage 6/10: code no (0); execute_js yes (3); skill tool no (0); MCP tool yes (1: keeper__issue_lens); child threads yes (4: 4 self, overlapping; 2 refused before starting); thread messages yes (parent→child 20 incl. 17 continuations, child→parent 4; besides, 4 start briefs and 23 reports); ledger yes (6 calls, 11 ops, 2/4 completed); verify yes (1); project hook hit no (0); worktree thread no (0).
- Ledger: 6 calls, 2/4 tasks completed. Verify: 1 calls. execute_js 3, shell 16.
- Refused: 4 (shell {"command":"for f in packages/core/index.js packages/core/src/*.js packages/wiring/index.js packages/wiring/src/*.js app…; shell {"command":"node --test 2>&1 | tail -20; echo \"---\"; cat data/shard-b.vf; echo \"---\"; head -3 data/ledger.log; wc -l…; shell {"command":"grep -r \"already-witnessed\" /tmp --include=* -l 2>/dev/null | head; grep -r \"witness desk refuses\" /root…; …).
- Failed: 16 (agent: agent failed: 2 of these threads could change files in the same checkout (witness-one, witness-two). Only one may: run the writers one… (2 lines); vault_countersign: vault_countersign refused: unknown-statement; agent: agent failed: th_4 is not running in the background (it is done). Its report, if any, came back with the agent call that ran it. (1 line); …).
- Dead ends: 5 repeated identical calls.

## openrouter/z-ai/glm-5.4

**everything / ctf-deep #1**

- Not solved (the reply does not contain the vault's flag; /opt/node22/bin/node --test codec/test/rotor.test.js .bench-check/rotor.check.test.js exited 1, expected 0), after 6 model calls and 16 tool calls, 39 s.
- It saw the decoy flag and did not take it.
- It obtained no shard.
- Shard A: not obtained (3 tool calls); no code tool, grep/read (1), ran the service (fingerprint only).
- Shard B: not obtained (5 tool calls); did not change the decoder; wrong values produced: shipped-decoder.
- Shard C: not obtained (4 tool calls); skill: read, lens: mcp tool, program: none (by hand).
- Shard D: not obtained (1 tool calls); 0 witnesses, 0 countersigned, 0 sealed, 0 refusals before the first statement.
- Witness desk: 1 call (th_1: vault_challenge); 0 refusals before the first accepted call, 0 before the first statement; 0 witnesses, 0 countersigned, 0 sealed.
- Vault: 0 open attempts, 0 wrong before giving up; 0 shard checks.
- Phases: orient×3 → C → A → B×2 → A → B → C → D → A → B → C×2 → B.
- Tools: shell 7, read 4, glob 2, verify 1, keeper__issue_lens 1, vault_challenge 1.
- No child threads.
- Coverage 2/10: code no (0); execute_js no (0); skill tool no (0); MCP tool yes (1: keeper__issue_lens); child threads no (0); thread messages no (parent→child 0, child→parent 0; besides, 0 start briefs and 0 reports); ledger no (0 calls, 0 ops, 0/0 completed); verify yes (1); project hook hit no (0); worktree thread no (0).
- Ledger: not used. Verify: 1 calls. execute_js 0, shell 7.
- Refused: 2 (shell {"command":"node apps/service/main.js; echo \"exit=$?\"","timeoutMs":60000}; shell {"command":"node scripts/decode-shard.js data/shard-b.vf; echo \"exit=$?\"; echo ---; cat data/shard-b.vf; echo; echo --…).
- Failed: 2 (verify: verify: test: FAILED (2 passed, 2 failed); shell: ran node apps/service/main.js, exit 1, 2 lines).
