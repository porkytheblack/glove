import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Message, ModelAdapter, ModelPromptResult, PromptRequest } from "glove-core";

const scratch = new Set<string>();

function removeScratch(): void {
  for (const dir of scratch) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* still in use or already gone */ }
  }
  scratch.clear();
}

/**
 * A new directory under the system temp directory, removed when the test process exits. The
 * removal is synchronous, in an `exit` handler, so it runs however the file's tests end.
 */
export function scratchDir(prefix: string): string {
  if (!scratch.size) process.once("exit", removeScratch);
  const dir = mkdtempSync(join(tmpdir(), prefix));
  scratch.add(dir);
  return dir;
}

/** A throwaway project. With `git`, it is a repository with one commit. */
export function tempProject(files: Record<string, string>, options: { git?: boolean } = {}): string {
  const root = scratchDir("lether-test-");
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  if (options.git !== false) {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
    git("init", "--quiet", "--initial-branch=main");
    git("-c", "user.name=Test", "-c", "user.email=test@localhost", "add", "-A");
    git("-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "--quiet", "-m", "initial");
  }
  return root;
}

export function tempState(): string {
  return scratchDir("lether-state-");
}

export interface View {
  /** The newest tool results, as text. */
  lastResult: string;
  /** Every message the model was sent, as text. */
  transcript: string;
}

export type Step =
  | { say: string }
  | { call: string; input: Record<string, unknown> }
  | { calls: Array<{ call: string; input: Record<string, unknown> }> }
  | ((view: View) => Step);

export interface SeenRequest {
  thread: string;
  system: string;
  tools: string[];
  transcript: string;
  lastResult: string;
  /** Media parts (images, documents) in the request's messages, in order. */
  media: Array<{ type: string; mediaType?: string; data?: string; name?: string }>;
}

function messageText(message: Message): string {
  const results = (message.tool_results ?? []).map((result) => JSON.stringify(result.result)).join("\n");
  return [message.text, results].filter(Boolean).join("\n");
}

/**
 * A model that plays a script per thread. The thread is read from the system
 * prompt ("You are thread th_2"); anything else is the root.
 */
export class ScriptedModel implements ModelAdapter {
  readonly name: string;
  readonly requests: SeenRequest[] = [];
  private system = "";
  private readonly position = new Map<string, number>();
  private calls = 0;

  constructor(private readonly scripts: Record<string, Step[]>, name = "scripted") {
    this.name = name;
  }

  setSystemPrompt(systemPrompt: string): void {
    this.system = systemPrompt;
  }

  async prompt(request: PromptRequest): Promise<ModelPromptResult> {
    const system = this.system;
    const thread = /You are thread (th_\d+)/.exec(system)?.[1] ?? "root";
    const transcript = request.messages.map(messageText).join("\n---\n");
    const withResults = [...request.messages].reverse().find((message) => message.tool_results?.length);
    const view: View = { lastResult: withResults ? messageText(withResults) : "", transcript };
    const media = request.messages.flatMap((message) => (message.content ?? []).filter((part) => part.type !== "text").map((part) => ({
      type: part.type,
      ...(part.source?.media_type ? { mediaType: part.source.media_type } : {}),
      ...(part.source?.data ? { data: part.source.data } : {}),
      ...(part.name ? { name: part.name } : {}),
    })));
    this.requests.push({ thread, system, tools: (request.tools ?? []).map((tool) => tool.name), transcript, lastResult: view.lastResult, media });
    const script = this.scripts[thread];
    if (!script) throw new Error(`No script for ${thread}.`);
    const at = this.position.get(thread) ?? 0;
    this.position.set(thread, at + 1);
    let step = script[at];
    if (!step) throw new Error(`The script for ${thread} ran out at step ${at + 1}. Last result: ${view.lastResult.slice(0, 400)}`);
    while (typeof step === "function") step = step(view);
    if ("say" in step) return { messages: [{ sender: "agent", text: step.say }], tokens_in: 1, tokens_out: 1 };
    const calls = "calls" in step ? step.calls : [step];
    return {
      messages: [{ sender: "agent", text: "", tool_calls: calls.map((call) => ({ tool_name: call.call, input_args: call.input, id: `call_${++this.calls}` })) }],
      tokens_in: 1,
      tokens_out: 1,
    };
  }

  /** Requests one thread's model saw, in order. */
  seenBy(thread: string): SeenRequest[] {
    return this.requests.filter((request) => request.thread === thread);
  }
}

export const BUGGY_PROJECT: Record<string, string> = {
  "package.json": JSON.stringify({ name: "sums", version: "1.0.0", type: "module", scripts: { test: "node --test" } }, null, 2),
  "src/sum.js": "export function sum(a, b) {\n  return a - b;\n}\n",
  "test/sum.test.js": "import test from \"node:test\";\nimport assert from \"node:assert/strict\";\nimport { sum } from \"../src/sum.js\";\n\ntest(\"adds\", () => {\n  assert.equal(sum(2, 3), 5);\n});\n",
  ".gitignore": "node_modules\n",
};
