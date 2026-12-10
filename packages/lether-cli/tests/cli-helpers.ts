/** Helpers for the command-line tests: a scripted model, throwaway projects and homes, and captured streams. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import type { Message, ModelAdapter, ModelPromptResult, PromptRequest } from "glove-core";
import { main, type MainIo } from "../src/run.js";

/** A throwaway project. With `git`, it is a repository with one commit. */
export function tempProject(files: Record<string, string>, options: { git?: boolean } = {}): string {
  const root = mkdtempSync(join(tmpdir(), "lether-cli-test-"));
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

export function tempHome(): string {
  return mkdtempSync(join(tmpdir(), "lether-cli-home-"));
}

export interface View {
  lastResult: string;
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
  /** Image parts in the request's messages. */
  images: number;
}

function messageText(message: Message): string {
  const results = (message.tool_results ?? []).map((result) => JSON.stringify(result.result)).join("\n");
  return [message.text, results].filter(Boolean).join("\n");
}

/** A model that plays a script per thread (copied from lether's tests). */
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
    this.requests.push({ thread, system, tools: (request.tools ?? []).map((tool) => tool.name), transcript, lastResult: view.lastResult, images: request.messages.reduce((sum, message) => sum + (message.content ?? []).filter((part) => part.type === "image").length, 0) });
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
}

export interface Captured {
  code: number;
  stdout: string;
  stderr: string;
}

function sink(): { stream: PassThrough; text: () => string } {
  const stream = new PassThrough();
  const chunks: Buffer[] = [];
  stream.on("data", (chunk: Buffer) => chunks.push(chunk));
  return { stream, text: () => Buffer.concat(chunks).toString("utf8") };
}

/** Run `main` in-process with captured streams. `home` and `cwd` are required: no test touches the real ones. */
export async function run(argv: string[], options: Partial<MainIo> & { home: string; cwd: string; input?: string }): Promise<Captured> {
  const out = sink();
  const err = sink();
  const { input, ...rest } = options;
  const io: MainIo = {
    stdin: Readable.from(input === undefined ? [] : [Buffer.from(input)]),
    stdout: out.stream,
    stderr: err.stream,
    // No provider keys or LETHER_* variables leak in from the machine running the tests.
    env: { PATH: process.env.PATH, HOME: options.home },
    isTTY: false,
    ...rest,
  };
  const code = await main(argv, io);
  await new Promise((resolve) => setImmediate(resolve));
  return { code, stdout: out.text(), stderr: err.text() };
}

/** A project with no checks of its own, so the completion gate has nothing to hold an edit to. */
export function plainProject(): string {
  return tempProject({ "a.txt": "one\n" });
}

/** A project whose test script the gate will want run after an edit. */
export function checkedProject(): string {
  return tempProject({
    "package.json": JSON.stringify({ name: "sums", version: "1.0.0", type: "module", scripts: { test: "node --test" } }, null, 2),
    "src/sum.js": "export function sum(a, b) {\n  return a - b;\n}\n",
    "test/sum.test.js": "import test from \"node:test\";\nimport assert from \"node:assert/strict\";\nimport { sum } from \"../src/sum.js\";\n\ntest(\"adds\", () => {\n  assert.equal(sum(2, 3), 5);\n});\n",
    ".gitignore": "node_modules\n",
  });
}

/** The edit run most tests share: read a.txt, change one to two, report. */
export function editScript(): ScriptedModel {
  return new ScriptedModel({
    root: [
      { call: "read", input: { path: "a.txt" } },
      { call: "edit", input: { path: "a.txt", old: "one", new: "two" } },
      { say: "Changed a.txt." },
    ],
  });
}
