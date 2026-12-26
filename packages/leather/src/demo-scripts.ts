import type { DemoStep, DemoTurn } from "./demo-model.js";

// Scripted stand-ins for a model, chosen with LEATHER_DEMO_SCRIPT. The tests
// drive Leather through Foundry with these, so the whole path (assembly,
// tools, permissions, approvals, transcripts) runs without a provider.

const say = (text: string): DemoStep => ({ say: text });
const call = (tool: string, input: Record<string, unknown>): DemoStep => ({ call: tool, input });

/** Fix the off-by-sign bug in src/sum.js, then run the tests (a command that asks). */
function fixSum({ called, lastResult }: DemoTurn): DemoStep {
  const step = called.length;
  if (step === 0) return call("list", { pattern: "**/*.js" });
  if (step === 1) return call("grep", { pattern: "a - b" });
  if (step === 2) return call("read_file", { path: "src/sum.js" });
  if (step === 3) return call("edit_file", { path: "src/sum.js", old_string: "return a - b;", new_string: "return a + b;" });
  if (step === 4) return call("bash", { command: "node --test > test-output.txt 2>&1; cat test-output.txt", description: "Run the test suite" });
  const passed = /pass 1/.test(lastResult) && /fail 0/.test(lastResult);
  return say(passed ? "Fixed `sum` in src/sum.js:2 (it subtracted). `node --test` passes." : `The tests still fail: ${lastResult.slice(0, 400)}`);
}

/** In plan mode: try to edit anyway, and report what happened. */
function plan({ called, lastResult }: DemoTurn): DemoStep {
  if (called.length === 0) return call("read_file", { path: "src/sum.js" });
  if (called.length === 1) return call("edit_file", { path: "src/sum.js", old_string: "return a", new_string: "return 0 * a" });
  return say(`Plan: see src/sum.js:2. Edit attempt said: ${lastResult.slice(0, 300)}`);
}

/** A command leather.json denies. */
function denied({ called, lastResult }: DemoTurn): DemoStep {
  if (called.length === 0) return call("bash", { command: "rm -rf build" });
  return say(`Refused: ${lastResult.slice(0, 300)}`);
}

/** A command that would run long, for stopping mid-way. */
function slow({ called, lastResult }: DemoTurn): DemoStep {
  if (called.length === 0) return call("bash", { command: "sleep 30 && touch slept.txt" });
  return say(`Done: ${lastResult.slice(0, 200)}`);
}

const SCRIPTS: Record<string, (turn: DemoTurn) => DemoStep> = { "fix-sum": fixSum, plan, denied, slow };

export function demoScript(name: string): (turn: DemoTurn) => DemoStep {
  const script = SCRIPTS[name];
  if (!script) throw new Error(`No demo script "${name}". Scripts: ${Object.keys(SCRIPTS).join(", ")}.`);
  return script;
}
