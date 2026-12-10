import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Message, ModelAdapter, ModelPromptResult, PromptRequest } from "glove-core";
import { z } from "zod";
import type { LetherExtension } from "../src/index.js";
import type { Step, View } from "./helpers.js";

/** A directory to stand in for the user's home. */
export function tempHome(): string {
  return mkdtempSync(join(tmpdir(), "lether-home-"));
}

export const BASE = { mode: "accept-edits" as const, rules: { allow: ["shell(node --test)"] }, checks: { test: "node --test" } };

/** The ledger revision the model was last shown. */
export function revision(view: View): number {
  const all = [...view.transcript.matchAll(/<tasks revision="(\d+)">/g)];
  return Number(all.at(-1)?.[1] ?? 0);
}

/** Turn one of the two-turn proof: fix, verify, complete. */
export const TURN_ONE: Step[] = [
  { call: "tasks", input: { revision: 0, ops: [{ op: "add", title: "Fix sum" }, { op: "start", id: "T1" }] } },
  { call: "read", input: { path: "src/sum.js" } },
  { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "a + b" } },
  { call: "verify", input: {} },
  { call: "tasks", input: { revision: 1, ops: [{ op: "complete", id: "T1" }] } },
  { say: "Fixed sum in src/sum.js:2." },
];

/** Turn two: the check is asked for again on unchanged files. */
export const TURN_TWO: Step[] = [{ call: "verify", input: {} }, { say: "Still passing." }];

/** A tool that kills its own process partway through a call, as a crash would. */
export function crashExtension(): LetherExtension {
  return {
    name: "crash",
    tools: () => [{
      name: "hang",
      description: "Wait.",
      inputSchema: z.object({}),
      kind: "read",
      run: async () => {
        // Long enough for the debounced snapshot to be written first.
        await sleep(800);
        process.kill(process.pid, "SIGKILL");
        return { ok: true, text: "unreachable" };
      },
    }],
  };
}

/** A run that dies mid-turn while its child thread is running. */
export const DYING: Record<string, Step[]> = {
  root: [
    { call: "tasks", input: { revision: 0, ops: [{ op: "add", title: "Fix sum" }, { op: "start", id: "T1" }] } },
    { call: "read", input: { path: "src/sum.js" } },
    { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "a + b" } },
    { call: "agent", input: { runs: [{ name: "helper", goal: "Check the docs mention sum." }] } },
  ],
  th_2: [
    { call: "tasks", input: { revision: 1, ops: [{ op: "add", title: "Check docs" }, { op: "start", id: "T2" }] } },
    { call: "hang", input: {} },
  ],
};

export interface Usage {
  tokens_in: number;
  tokens_out: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

/**
 * A model that reads the same file `steps` times and then answers, reporting
 * the usage `usage(step)` gives for each request. A compaction request is
 * answered with a summary.
 */
export class MeteredModel implements ModelAdapter {
  readonly name = "metered";
  step = 0;
  compactions = 0;
  readonly seen: Message[][] = [];

  constructor(private readonly steps: number, private readonly usage: (step: number) => Usage) {}

  setSystemPrompt(): void {}

  async prompt(request: PromptRequest): Promise<ModelPromptResult> {
    this.seen.push(request.messages);
    if (request.messages.at(-1)?.is_compaction_request) {
      this.compactions++;
      return { messages: [{ sender: "agent", text: "Summary: read src/sum.js several times." }], tokens_in: 90_000, tokens_out: 400 };
    }
    const step = this.step++;
    const usage = this.usage(step);
    if (step >= this.steps) return { messages: [{ sender: "agent", text: "Read it." }], ...usage };
    return {
      messages: [{ sender: "agent", text: "", tool_calls: [{ tool_name: "read", input_args: { path: "src/sum.js" }, id: `call_${step}` }] }],
      ...usage,
    };
  }
}

/** Run a script under tsx in a fresh node process. `NODE_TEST_CONTEXT` is dropped so nothing in it reports to this runner. */
export function runScript(script: string, args: string[], options: { onLine?: (line: string, child: ReturnType<typeof spawn>) => void } = {}): Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }> {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--no-warnings", "--import", "tsx", script, ...args], { cwd: join(import.meta.dirname, ".."), env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let pending = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk;
      pending += chunk;
      let newline: number;
      while ((newline = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        options.onLine?.(line, child);
      }
    });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

export const FIXTURE = join(import.meta.dirname, "fixtures", "store", "run.ts");
