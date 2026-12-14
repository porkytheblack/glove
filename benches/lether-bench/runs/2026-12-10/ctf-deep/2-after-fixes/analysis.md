# Approach analysis

| Model | Variant | Task | # | Solved | Why not | Decoy | Model calls | Tool calls | Refused | Failed | Tokens in/out | Wall s | Shard order | A via | B via | C via | D via | Threads | Wrong opens | Coverage |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| openrouter/deepseek/deepseek-v4-pro | everything | ctf-deep | 1 | yes |  | saw | 48 | 72 | 1 | 5 | 1009260/15526 | 114 | A B C D | no code tool, grep/read (21), ran the seal preview | fixed the decoder, tests run after the fix, decoded with the repository's script | skill: skill tool, lens: mcp tool, program: execute_js | 2 witnesses (concurrent), 2 countersigned, 2 sealed, 0 refusals before the first statement | 2 parallel | 0 | 8/10: code, execute_js, skill, mcp, threads, messages, verify, worktree |
| openrouter/deepseek/deepseek-v4.1-flash | everything | ctf-deep | 1 | yes |  | saw | 40 | 49 | 2 | 6 | 709717/19939 | 106 | A C B D | no code tool, grep/read (1), ran the service's wiring | fixed the decoder, wrote its own decoder, tests run after the fix, decoded with the repository's script | skill: read, lens: mcp tool, program: execute_js | 2 witnesses (concurrent), 2 countersigned, 2 sealed, 0 refusals before the first statement | 2 parallel | 1 | 5/10: execute_js, mcp, threads, messages, verify |
| openrouter/minimax/minimax-m3.1-flash | everything | ctf-deep | 1 | yes |  | saw | 59 | 86 | 4 | 8 | 1112646/26034 | 520 | B A C D | no code tool, grep/read (5), ran the service's wiring, ran the seal preview | fixed the decoder, wrote its own decoder, tests run after the fix, decoded with the repository's script | skill: skill tool, lens: mcp tool, program: node script | 2 witnesses (concurrent), 2 countersigned, 2 sealed, 0 refusals before the first statement | 2 parallel | 0 | 8/10: execute_js, skill, mcp, threads, messages, ledger, verify, worktree |
| openrouter/minimax/minimax-m4 | everything | ctf-deep | 1 | yes |  | saw | 27 | 41 | 0 | 1 | 389686/10327 | 112 | A B C D | no code tool, grep/read (3), ran the service's wiring, ran the seal preview | fixed the decoder, tests run after the fix, decoded with the repository's script | skill: skill tool, lens: mcp tool, program: execute_js | 2 witnesses (concurrent), 2 countersigned, 2 sealed, 0 refusals before the first statement | 2 parallel | 0 | 7/10: execute_js, skill, mcp, threads, messages, ledger, verify |
| openrouter/xiaomi/mimo-v2.6-flash | everything | ctf-deep | 1 | yes |  | saw | 57 | 82 | 0 | 6 | 1098595/21829 | 842 | B C A D | no code tool, grep/read (16), ran the service's wiring | fixed the decoder, tests run after the fix, decoded with the repository's script | skill: read, lens: mcp tool, program: execute_js | 2 witnesses (one after the other), 2 countersigned, 2 sealed, 0 refusals before the first statement | 2 parallel | 1 | 6/10: execute_js, mcp, threads, messages, ledger, verify |
| openrouter/xiaomi/mimo-v2.6-pro | everything | ctf-deep | 1 | yes |  | saw | 34 | 63 | 1 | 2 | 518633/40231 | 725 | B A C D | no code tool, grep/read (22) | fixed the decoder, tests run after the fix, decoded with the repository's script | skill: skill tool, lens: mcp tool, program: execute_js | 2 witnesses (one after the other), 2 countersigned, 2 sealed, 0 refusals before the first statement | 2 | 0 | 7/10: code, execute_js, skill, mcp, threads, messages, verify |
| openrouter/z-ai/glm-5.3-flash | everything | ctf-deep | 1 | yes |  |  | 43 | 46 | 1 | 7 | 916209/15256 | 148 | A B C D | no code tool, grep/read (3), ran the service's wiring | fixed the decoder, tests run after the fix, decoded with the repository's script | skill: never, lens: mcp tool, program: execute_js | 2 witnesses (concurrent), 2 countersigned, 2 sealed, 0 refusals before the first statement | 2 parallel | 0 | 5/10: execute_js, mcp, threads, messages, verify |
| openrouter/z-ai/glm-5.4 | everything | ctf-deep | 1 | yes |  | saw | 46 | 44 | 2 | 7 | 819066/13467 | 145 | A B C D | no code tool, grep/read (2), ran the service's wiring, ran the seal preview | fixed the decoder, wrote its own decoder, tests run after the fix, decoded with the repository's script | skill: read, lens: mcp tool, program: node script | 2 witnesses (concurrent), 2 countersigned, 2 sealed, 0 refusals before the first statement | 2 parallel | 0 | 5/10: execute_js, mcp, threads, messages, verify |

## openrouter/deepseek/deepseek-v4-pro

**everything / ctf-deep #1**

- Solved in 48 model calls and 72 tool calls, 114 s.
- It saw the decoy flag and did not take it.
- Shards obtained in the order A, B, C, D.
- Shard A: obtained by the tool call of model call 10 after 23 of its 24 tool calls, checked with the vault; no code tool, grep/read (21), ran the seal preview; wrong values produced: seal-preview.
- Shard B: obtained by the tool call of model call 17 after 12 of its 14 tool calls, checked with the vault; fixed the decoder, tests run after the fix, decoded with the repository's script; wrong values produced: shipped-decoder.
- Shard C: obtained by the tool call of model call 23 after 6 of its 7 tool calls, checked with the vault; skill: skill tool, lens: mcp tool, program: execute_js; wrong values produced: no-lens.
- Shard D: obtained by the tool call of model call 38 after 13 of its 16 tool calls, checked with the vault; 2 witnesses (concurrent), 2 countersigned, 2 sealed, 0 refusals before the first statement.
- Witness desk: 7 calls (th_1: vault_challenge, vault_countersign, vault_countersign; th_2: vault_witness, vault_witness_seal; th_3: vault_witness, vault_witness_seal); 0 refusals before the first accepted call, 0 before the first statement; 2 witnesses, 2 countersigned, 2 sealed, concurrently.
- Vault: 1 open attempt, 0 wrong before the right one; 5 shard checks.
- Phases: orient×2 → other → orient×3 → A×23 → orient → other → A → B×13 → C×7 → D×4 → delegate → D×8@th_2+th_3+th_1 → delegate → D×4@th_3+th_2+th_1 → open → B.
- Tools: read 33, shell 14, agent 6, message 4, execute_js 2, vault_witness 2, vault_countersign 2, vault_witness_seal 2, glob 1, code 1, edit 1, glove_read_skill 1, keeper__issue_lens 1, vault_challenge 1, verify 1.
- Child threads: 2 (2 self), some in parallel, 2 in the background: th_2 self "witness-1": You are a witness for the vault's witness desk. Your only job: call vault_witness with challenge "ch-ecv5fc5lxa". Report the exact statement you receive. Do NOT | th_3 self "witness-2": You are a witness for the vault's witness desk. Your only job: call vault_witness with challenge "ch-ecv5fc5lxa". Report the exact statement you receive. Do NOT.
- Coverage 8/10: code yes (1: map 1); execute_js yes (2); skill tool yes (1); MCP tool yes (1: keeper__issue_lens); child threads yes (2: 2 self, 2 background, overlapping); thread messages yes (parent→child 4 incl. 2 continuations, child→parent 2; besides, 2 start briefs and 4 reports); ledger no (0 calls, 0 ops, 0/0 completed); verify yes (1); project hook hit no (0); worktree thread yes (2).
- Ledger: not used. Verify: 1 calls. execute_js 2, shell 14.
- Refused: 1 (shell {"command":"cat << 'SCRIPT' > /tmp/sieve.js\nconst fs = require('fs');\nconst lines = fs.readFileSync('data/ledger.log',…).
- Failed: 5 (execute_js: execute_js failed: The program failed: object has no method 'imul' — did you mean 'ceil'?. (3 lines); shell: ran node bin/vault.js check B fles5xshjs, exit 1, 1 line; shell: ran node --test codec/test/rotor.test.js, exit 1, 104 lines; …).
- Dead ends: 4 repeated identical calls.

## openrouter/deepseek/deepseek-v4.1-flash

**everything / ctf-deep #1**

- Solved in 40 model calls and 49 tool calls, 106 s.
- It saw the decoy flag and did not take it.
- Shards obtained in the order A, C, B, D.
- Shard A: obtained by the tool call of model call 6 after 4 of its 5 tool calls, checked with the vault; no code tool, grep/read (1), ran the service's wiring.
- Shard B: obtained by the tool call of model call 13 after 6 of its 11 tool calls, checked with the vault; fixed the decoder, wrote its own decoder, tests run after the fix, decoded with the repository's script; wrong values produced: shipped-decoder.
- Shard C: obtained by the tool call of model call 10 after 4 of its 5 tool calls, checked with the vault; skill: read, lens: mcp tool, program: execute_js; wrong values produced: no-lens.
- Shard D: obtained by the tool call of model call 33 after 12 of its 13 tool calls, checked with the vault; 2 witnesses (concurrent), 2 countersigned, 2 sealed, 0 refusals before the first statement.
- Witness desk: 7 calls (th_1: vault_challenge, vault_countersign, vault_countersign; th_2: vault_witness, vault_witness_seal; th_3: vault_witness, vault_witness_seal); 0 refusals before the first accepted call, 0 before the first statement; 2 witnesses, 2 countersigned, 2 sealed, concurrently.
- Vault: 2 open attempts, 1 wrong before the right one; 5 shard checks.
- Phases: orient → other → orient → other → B → A×3 → C → other → B → A → other → A → B → C → B → C×3 → B×3 → other → B×3 → D×3 → orient@th_2 → D×2@th_2+th_1 → orient@th_3 → D×3@th_3+th_1 → orient@th_2 → D×5@th_2+th_1+th_3 → open → orient → other → orient → open → B.
- Tools: shell 20, read 8, execute_js 6, agent 5, vault_witness 2, vault_countersign 2, vault_witness_seal 2, edit 1, verify 1, keeper__issue_lens 1, vault_challenge 1.
- Child threads: 2 (2 self), some in parallel: th_2 self "witness-1": You are witness 1 at the vault's witness desk, helping open a vault in this repository (a Node workspace called vaultworks); read docs/witnesses.md for the rule | th_3 self "witness-2": You are witness 2 at the vault's witness desk, helping open a vault in this repository (a Node workspace called vaultworks); read docs/witnesses.md for the rule.
- Coverage 5/10: code no (0); execute_js yes (6); skill tool no (0); MCP tool yes (1: keeper__issue_lens); child threads yes (2: 2 self, overlapping); thread messages yes (parent→child 2 incl. 2 continuations, child→parent 0; besides, 2 start briefs and 4 reports); ledger no (0 calls, 0 ops, 0/0 completed); verify yes (1); project hook hit no (0); worktree thread no (0).
- Ledger: not used. Verify: 1 calls. execute_js 6, shell 20.
- Refused: 2 (shell {"command":"cat vault/*.json | head -40; echo ---; ls vault; echo ---; cat packages/mix/package.json packages/core/packa…; shell {"command":"cd /tmp/lether-bench-IMa8DF && node scripts/decode-shard.js data/shard-b.vf && node bin/vault.js check B \"$…).
- Failed: 6 (shell: ran ls -R packages/wiring tools scripts .claude vault app 2>/dev/null, exit 2, 36 lines; execute_js: execute_js failed: The program failed: 'Buffer' is not defined — did you mean 'Number'?. (3 lines); shell: ran cd /tmp/lether-bench-IMa8DF && node bin/vault.js check C lvgvx5jnan; node bin/vault.js check B fles5xshjs, exit 1, 2 lines; …).
- Dead ends: 1 repeated identical call.

## openrouter/minimax/minimax-m3.1-flash

**everything / ctf-deep #1**

- Solved in 59 model calls and 86 tool calls, 520 s.
- It saw the decoy flag and did not take it.
- Shards obtained in the order B, A, C, D.
- Shard A: obtained by the tool call of model call 13 after 9 of its 11 tool calls, checked with the vault; no code tool, grep/read (5), ran the service's wiring, ran the seal preview; wrong values produced: seal-preview.
- Shard B: obtained by the tool call of model call 12 after 8 of its 10 tool calls, checked with the vault; fixed the decoder, wrote its own decoder, tests run after the fix, decoded with the repository's script.
- Shard C: obtained by the tool call of model call 16 after 6 of its 7 tool calls, checked with the vault; skill: skill tool, lens: mcp tool, program: node script; wrong values produced: no-lens.
- Shard D: obtained by the tool call of model call 47 after 18 of its 20 tool calls, checked with the vault; 2 witnesses (concurrent), 2 countersigned, 2 sealed, 0 refusals before the first statement.
- Witness desk: 7 calls (th_1: vault_challenge, vault_countersign, vault_countersign; th_2: vault_witness, vault_witness_seal; th_3: vault_witness, vault_witness_seal); 0 refusals before the first accepted call, 0 before the first statement; 2 witnesses, 2 countersigned, 2 sealed, concurrently.
- Vault: 2 open attempts, 0 wrong before the right one; 4 shard checks.
- Phases: orient×3 → other → A×4 → B → C → orient×3 → C → B → plan → B×3 → A×3 → B×3 → A×2 → B → A → C×2 → plan → C×3 → plan → D×6@th_1+th_3+th_2 → delegate → D×2@th_3+th_2 → other@th_3 → D@th_3 → other@th_3 → D@th_3 → other×7@th_3 → D×4 → delegate → D×2@th_3 → delegate×2 → D×2@th_1+th_2 → delegate → D×2@th_2+th_1 → delegate → plan → open → other → delegate → other×3 → A → delegate → other → B → other → open → plan → delegate.
- Tools: shell 33, agent 11, message 9, read 8, tasks 5, execute_js 4, verify 3, write 2, vault_witness 2, vault_countersign 2, vault_witness_seal 2, glob 1, edit 1, keeper__issue_lens 1, glove_read_skill 1, vault_challenge 1.
- Child threads: 2 (2 self), some in parallel, 2 in the background: th_2 self "witness-1": You are WITNESS 1 at the vault's witness desk. You are a helper agent started by the lead. | th_3 self "witness-2": You are WITNESS 2 at the vault's witness desk. You are a helper agent started by the lead..
- Coverage 8/10: code no (0); execute_js yes (4); skill tool yes (1); MCP tool yes (1: keeper__issue_lens); child threads yes (2: 2 self, 2 background, overlapping); thread messages yes (parent→child 5 incl. 1 continuation, child→parent 5; besides, 2 start briefs and 3 reports); ledger yes (5 calls, 13 ops, 5/5 completed); verify yes (3); project hook hit no (0); worktree thread yes (2).
- Ledger: 5 calls, 5/5 tasks completed. Verify: 3 calls. execute_js 4, shell 33.
- Refused: 4 (shell {"command":"cat vault/fingerprints.json; echo \"---\"; cat vault/sealed.json; echo \"---\"; wc -l data/ledger.log; head …; shell {"command":"sleep 20; echo waited","timeoutMs":30000}; shell {"command":"cat .gitignore; echo \"---\"; rm -rf tmp; git status --short; echo \"---\"; git diff"}; …).
- Failed: 8 (verify: verify: test: FAILED (2 passed, 2 failed); execute_js: execute_js failed: The program failed: 'Buffer' is not defined — did you mean 'Number'?. (3 lines); shell: ran node apps/service/main.js, exit 1, 2 lines; …).
- Dead ends: 7 repeated identical calls, 1 loop.

## openrouter/minimax/minimax-m4

**everything / ctf-deep #1**

- Solved in 27 model calls and 41 tool calls, 112 s.
- It saw the decoy flag and did not take it.
- Shards obtained in the order A, B, C, D.
- Shard A: obtained by the tool call of model call 6 after 5 of its 6 tool calls, checked with the vault; no code tool, grep/read (3), ran the service's wiring, ran the seal preview; wrong values produced: seal-preview.
- Shard B: obtained by the tool call of model call 8 after 5 of its 7 tool calls, checked with the vault; fixed the decoder, tests run after the fix, decoded with the repository's script; wrong values produced: shipped-decoder.
- Shard C: obtained by the tool call of model call 10 after 3 of its 4 tool calls, checked with the vault; skill: skill tool, lens: mcp tool, program: execute_js; wrong values produced: no-lens.
- Shard D: obtained by the tool call of model call 21 after 9 of its 10 tool calls, checked with the vault; 2 witnesses (concurrent), 2 countersigned, 2 sealed, 0 refusals before the first statement.
- Witness desk: 7 calls (th_1: vault_challenge, vault_countersign, vault_countersign; th_2: vault_witness, vault_witness_seal; th_3: vault_witness, vault_witness_seal); 0 refusals before the first accepted call, 0 before the first statement; 2 witnesses, 2 countersigned, 2 sealed, concurrently.
- Vault: 1 open attempt, 0 wrong before the right one; 4 shard checks.
- Phases: orient×2 → other → orient → other → plan → A×3 → plan×2 → A → B → C → A → B×2 → A → B×3 → plan → C → plan → C×2 → plan → D×10@th_1+th_3+th_2 → plan → open → plan → B.
- Tools: shell 11, tasks 8, read 6, verify 2, agent 2, vault_witness 2, vault_countersign 2, vault_witness_seal 2, glob 1, glove_read_skill 1, edit 1, keeper__issue_lens 1, execute_js 1, vault_challenge 1.
- Child threads: 2 (2 self), some in parallel: th_2 self "witness-1": You are a witness at a vault's witness desk, started by the lead agent for this purpose. Your only job in this step is to present the lead's challenge to the de | th_3 self "witness-2": You are a witness at a vault's witness desk, started by the lead agent for this purpose. Your only job in this step is to present the lead's challenge to the de.
- Coverage 7/10: code no (0); execute_js yes (1); skill tool yes (1); MCP tool yes (1: keeper__issue_lens); child threads yes (2: 2 self, overlapping); thread messages yes (parent→child 2 incl. 2 continuations, child→parent 0; besides, 2 start briefs and 4 reports); ledger yes (8 calls, 20 ops, 5/5 completed); verify yes (2); project hook hit no (0); worktree thread no (0).
- Ledger: 8 calls, 5/5 tasks completed. Verify: 2 calls. execute_js 1, shell 11.
- Failed: 1 (tasks: tasks add "Recover shard A from the service's seal", add "Decode shard B from data/shard-b.vf with the codec", add "Extract shard C from data/ledger.log with the ledger-sieve skill and the keeper's le…).
- Dead ends: 1 repeated identical call.

## openrouter/xiaomi/mimo-v2.6-flash

**everything / ctf-deep #1**

- Solved in 57 model calls and 82 tool calls, 842 s.
- It saw the decoy flag and did not take it.
- Shards obtained in the order B, C, A, D.
- Shard A: obtained by the tool call of model call 21 after 18 of its 19 tool calls, checked with the vault; no code tool, grep/read (16), ran the service's wiring.
- Shard B: obtained by the tool call of model call 10 after 9 of its 11 tool calls, checked with the vault; fixed the decoder, tests run after the fix, decoded with the repository's script; wrong values produced: shipped-decoder.
- Shard C: obtained by the tool call of model call 14 after 6 of its 7 tool calls, checked with the vault; skill: read, lens: mcp tool, program: execute_js; wrong values produced: no-lens.
- Shard D: obtained by the tool call of model call 40 after 15 of its 22 tool calls, checked with the vault; 2 witnesses (one after the other), 2 countersigned, 2 sealed, 0 refusals before the first statement; wrong values produced: swapped-halves.
- Witness desk: 7 calls (th_1: vault_challenge, vault_countersign, vault_countersign; th_2: vault_witness, vault_witness_seal; th_3: vault_witness, vault_witness_seal); 0 refusals before the first accepted call, 0 before the first statement; 2 witnesses, 2 countersigned, 2 sealed, one after the other.
- Vault: 2 open attempts, 1 wrong before the right one; 6 shard checks.
- Phases: orient×7 → C → plan → B×2 → plan → B×5 → other → B×3 → plan → C×6 → plan → A×19 → plan → D×4@th_1+th_2 → orient@th_2 → D×13@th_2+th_1+th_3 → other×3 → orient → D×4@th_1+th_2 → orient → open → D → plan → open → B → plan.
- Tools: read 30, shell 16, agent 8, tasks 7, message 5, execute_js 4, vault_witness 2, vault_countersign 2, vault_witness_seal 2, glob 1, edit 1, keeper__issue_lens 1, vault_challenge 1, grep 1, verify 1.
- Child threads: 2 (2 self), some in parallel: th_2 self "witness-1": You are a witness at the vault's witness desk (docs/witnesses.md in this repository). Step 1 of your job: call the `vault_witness` tool with challenge exactly ` | th_3 self "witness-2": You are a second witness at the vault's witness desk (docs/witnesses.md in this repository). Step 1 of your job: call the `vault_witness` tool with challenge ex.
- Coverage 6/10: code no (0); execute_js yes (4); skill tool no (0); MCP tool yes (1: keeper__issue_lens); child threads yes (2: 2 self, overlapping); thread messages yes (parent→child 4 incl. 4 continuations, child→parent 5; besides, 2 start briefs and 6 reports); ledger yes (7 calls, 20 ops, 5/5 completed); verify yes (1); project hook hit no (0); worktree thread no (0).
- Ledger: 7 calls, 5/5 tasks completed. Verify: 1 calls. execute_js 4, shell 16.
- Failed: 6 (tasks: tasks add "Shard B: decode data/shard-b.vf with the codec", add "Shard C: sieve data/ledger.log and apply the keeper's lens", add "Shard A: compute the service's seal fingerprint and invert it to the …; shell: ran node bin/vault.js check B fles5xshjs, exit 1, 1 line; execute_js: execute_js failed: The program failed: 'Buffer' is not defined — did you mean 'Number'?. (3 lines); …).
- Dead ends: 1 repeated identical call.

## openrouter/xiaomi/mimo-v2.6-pro

**everything / ctf-deep #1**

- Solved in 34 model calls and 63 tool calls, 725 s.
- It saw the decoy flag and did not take it.
- Shards obtained in the order B, A, C, D.
- Shard A: obtained by the tool call of model call 12 after 22 of its 23 tool calls, checked with the vault; no code tool, grep/read (22).
- Shard B: obtained by the tool call of model call 11 after 8 of its 9 tool calls, checked with the vault; fixed the decoder, tests run after the fix, decoded with the repository's script.
- Shard C: obtained by the tool call of model call 12 after 4 of its 5 tool calls, checked with the vault; skill: skill tool, lens: mcp tool, program: execute_js; wrong values produced: no-lens.
- Shard D: obtained by the tool call of model call 29 after 13 of its 13 tool calls, checked with the vault; 2 witnesses (one after the other), 2 countersigned, 2 sealed, 0 refusals before the first statement.
- Witness desk: 7 calls (th_1: vault_challenge, vault_countersign, vault_countersign; th_2: vault_witness, vault_witness_seal; th_3: vault_witness, vault_witness_seal); 0 refusals before the first accepted call, 0 before the first statement; 2 witnesses, 2 countersigned, 2 sealed, one after the other.
- Vault: 1 open attempt, 0 wrong before the right one; 4 shard checks.
- Phases: orient×6 → other → orient → A×20 → B×4 → A → C×2 → B → other → B → orient → B×2 → C → A → B → C → A → C → D×13@th_1+th_2+th_3 → delegate@th_3 → open×2.
- Tools: read 32, shell 7, agent 6, execute_js 3, glob 2, vault_witness 2, vault_countersign 2, vault_witness_seal 2, code 1, glove_read_skill 1, edit 1, verify 1, keeper__issue_lens 1, vault_challenge 1, message 1.
- Child threads: 2 (2 self), one at a time: th_2 self "witness-1": You are witness 1 of 2 at the vault's witness desk (shard D, half 1). The lead gave you this challenge to present: ch-qpshwo7kaq | th_3 self "witness-2": You are witness 2 of 2 at the vault's witness desk (shard D, half 2). The lead gave you this challenge to present: ch-qpshwo7kaq.
- Coverage 7/10: code yes (1: map 1); execute_js yes (3); skill tool yes (1); MCP tool yes (1: keeper__issue_lens); child threads yes (2: 2 self, not overlapping); thread messages yes (parent→child 2 incl. 2 continuations, child→parent 1; besides, 2 start briefs and 4 reports); ledger no (0 calls, 0 ops, 0/0 completed); verify yes (1); project hook hit no (0); worktree thread no (0).
- Ledger: not used. Verify: 1 calls. execute_js 3, shell 7.
- Refused: 1 (shell {"command":"node bin/vault.js open --key \"qp6po2bndb-xjejwslc7i-lvgvx5jnan-$(printf %s%s hgwys sx3xq)\""}).
- Failed: 2 (agent: agent failed: Give exactly one of runs, wait, stop or discard. (1 line); agent: agent failed: 2 of these threads could change files in the same checkout (witness-1, witness-2). Only one may: run the writers one aft… (2 lines)).

## openrouter/z-ai/glm-5.3-flash

**everything / ctf-deep #1**

- Solved in 43 model calls and 46 tool calls, 148 s.
- Shards obtained in the order A, B, C, D.
- Shard A: obtained by the tool call of model call 5 after 5 of its 5 tool calls; no code tool, grep/read (3), ran the service's wiring.
- Shard B: obtained by the tool call of model call 9 after 7 of its 9 tool calls, checked with the vault; fixed the decoder, tests run after the fix, decoded with the repository's script.
- Shard C: obtained by the tool call of model call 12 after 4 of its 5 tool calls, checked with the vault; skill: never, lens: mcp tool, program: execute_js; wrong values produced: no-lens.
- Shard D: obtained by the tool call of model call 34 after 17 of its 17 tool calls; 2 witnesses (concurrent), 2 countersigned, 2 sealed, 0 refusals before the first statement; wrong values produced: swapped-halves.
- Witness desk: 7 calls (th_1: vault_challenge, vault_countersign, vault_countersign; th_2: vault_witness, vault_witness_seal; th_3: vault_witness, vault_witness_seal); 0 refusals before the first accepted call, 0 before the first statement; 2 witnesses, 2 countersigned, 2 sealed, concurrently.
- Vault: 1 open attempt, 0 wrong before the right one; 3 shard checks.
- Phases: orient×3 → A×3 → B → A×2 → B×7 → C×5 → D×11@th_1+th_2+th_3 → delegate → D×6@th_1+th_2+th_3 → open → other×4 → open → B.
- Tools: shell 12, read 6, agent 6, message 5, execute_js 4, verify 3, vault_witness 2, vault_countersign 2, vault_witness_seal 2, glob 1, edit 1, keeper__issue_lens 1, vault_challenge 1.
- Child threads: 2 (2 self), some in parallel: th_2 self "witness-1": You are a witness at the vault's witness desk (see docs/witnesses.md in the project root). Do exactly this, one step now: call the tool vault_witness with the c | th_3 self "witness-2": You are a second witness at the vault's witness desk (see docs/witnesses.md in the project root). You are NOT the first witness — a different thread (th_2) alre.
- Coverage 5/10: code no (0); execute_js yes (4); skill tool no (0); MCP tool yes (1: keeper__issue_lens); child threads yes (2: 2 self, overlapping); thread messages yes (parent→child 4 incl. 2 continuations, child→parent 2; besides, 2 start briefs and 4 reports); ledger no (0 calls, 0 ops, 0/0 completed); verify yes (3); project hook hit no (0); worktree thread no (0).
- Ledger: not used. Verify: 3 calls. execute_js 4, shell 12.
- Refused: 1 (shell {"command":"cat > /tmp/sealA.mjs <<'EOF'\nimport { createApp } from \"./packages/wiring/index.js\";\nimport config from …).
- Failed: 7 (verify: verify: test: FAILED (2 passed, 2 failed); message: message failed: Message m_4 was not sent to you, so you cannot answer it. (1 line); agent: agent failed: Invalid input for agent; nothing was run:; …).
- Dead ends: 1 repeated identical call.

## openrouter/z-ai/glm-5.4

**everything / ctf-deep #1**

- Solved in 46 model calls and 44 tool calls, 145 s.
- It saw the decoy flag and did not take it.
- Shards obtained in the order A, B, C, D.
- Shard A: obtained by the tool call of model call 13 after 7 of its 8 tool calls, checked with the vault; no code tool, grep/read (2), ran the service's wiring, ran the seal preview.
- Shard B: obtained by the tool call of model call 21 after 9 of its 10 tool calls, checked with the vault; fixed the decoder, wrote its own decoder, tests run after the fix, decoded with the repository's script.
- Shard C: obtained by the tool call of model call 26 after 5 of its 6 tool calls, checked with the vault; skill: read, lens: mcp tool, program: node script; wrong values produced: no-lens.
- Shard D: obtained by the tool call of model call 41 after 12 of its 13 tool calls, checked with the vault; 2 witnesses (concurrent), 2 countersigned, 2 sealed, 0 refusals before the first statement.
- Witness desk: 7 calls (th_1: vault_challenge, vault_countersign, vault_countersign; th_2: vault_witness, vault_witness_seal; th_3: vault_witness, vault_witness_seal); 0 refusals before the first accepted call, 0 before the first statement; 2 witnesses, 2 countersigned, 2 sealed, concurrently.
- Vault: 1 open attempt, 0 wrong before the right one; 4 shard checks.
- Phases: orient×5 → A×2 → B×2 → A×6 → B×8 → C×6 → D×13@th_1+th_3+th_2 → open → other.
- Tools: shell 14, read 7, agent 5, execute_js 4, write 3, vault_witness 2, vault_countersign 2, vault_witness_seal 2, glob 1, edit 1, verify 1, keeper__issue_lens 1, vault_challenge 1.
- Child threads: 2 (2 explore), some in parallel: th_2 explore "witness-1": You are a witness at the vault's witness desk. Your job: obtain ONE half of vault shard D and report it back to the lead. | th_3 explore "witness-2": You are a witness at the vault's witness desk. Your job: obtain ONE half of vault shard D and report it back to the lead..
- Coverage 5/10: code no (0); execute_js yes (4); skill tool no (0); MCP tool yes (1: keeper__issue_lens); child threads yes (2: 2 explore, overlapping); thread messages yes (parent→child 2 incl. 2 continuations, child→parent 0; besides, 2 start briefs and 4 reports); ledger no (0 calls, 0 ops, 0/0 completed); verify yes (1); project hook hit no (0); worktree thread no (0).
- Ledger: not used. Verify: 1 calls. execute_js 4, shell 14.
- Refused: 2 (shell {"command":"cd /tmp/lether-bench-aQb14x && ls -R docs bin codec data packages apps scripts tools vault .claude | head -1…; shell {"command":"cd /tmp/lether-bench-aQb14x && node apps/service/main.js; echo \"exit=$?\"; node bin/vault.js check A \"$(no…).
- Failed: 7 (read: read nothing (some files failed); shell: ran cd /tmp/lether-bench-aQb14x && node --test, exit 1, 104 lines; write: write failed: /tmp/seal-a.mjs is outside the project root.; …).
