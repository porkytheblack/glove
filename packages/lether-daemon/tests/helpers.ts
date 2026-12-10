import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Message, ModelAdapter, ModelPromptResult, PromptRequest } from "glove-core";
import type { LetherEvent } from "lether";
import { startDaemon, type Daemon, type DaemonOptions } from "../src/daemon.js";

/** A throwaway project. With `git`, it is a repository with one commit. */
export function tempProject(files: Record<string, string>, options: { git?: boolean } = {}): string {
  const root = mkdtempSync(join(tmpdir(), "letherd-project-"));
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
  return mkdtempSync(join(tmpdir(), "letherd-home-"));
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

function messageText(message: Message): string {
  const results = (message.tool_results ?? []).map((result) => JSON.stringify(result.result)).join("\n");
  return [message.text, results].filter(Boolean).join("\n");
}

/** Copied from packages/lether/tests/helpers.ts: a model that plays a script per thread. */
export class ScriptedModel implements ModelAdapter {
  readonly name: string;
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
    const thread = /You are thread (th_\d+)/.exec(this.system)?.[1] ?? "root";
    const transcript = request.messages.map(messageText).join("\n---\n");
    const withResults = [...request.messages].reverse().find((message) => message.tool_results?.length);
    const view: View = { lastResult: withResults ? messageText(withResults) : "", transcript };
    const script = this.scripts[thread];
    if (!script) throw new Error(`No script for ${thread}.`);
    const at = this.position.get(thread) ?? 0;
    this.position.set(thread, at + 1);
    let step = script[at];
    if (!step) throw new Error(`The script for ${thread} ran out at step ${at + 1}.`);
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

/** The script of a turn that reads a.txt, edits it (which asks), and reports. */
export const EDIT_SCRIPT: Step[] = [
  { call: "read", input: { path: "a.txt" } },
  { call: "edit", input: { path: "a.txt", old: "one", new: "two" } },
  { say: "Changed a.txt." },
];

/** Models handed out in order, one per session; the last one is reused. */
export function modelQueue(...models: ModelAdapter[]): (name: string | undefined) => ModelAdapter | undefined {
  let next = 0;
  return (name) => {
    if (name !== undefined && name !== "default") return undefined;
    return models[Math.min(next++, models.length - 1)];
  };
}

/** A daemon over a temp home with offline, quiet sessions. Close it in `finally`. */
export async function testDaemon(options: Partial<DaemonOptions> & Pick<DaemonOptions, "resolveModel">): Promise<Daemon> {
  return startDaemon({
    home: options.home ?? tempHome(),
    persist: false,
    watch: false,
    semantic: false,
    ...options,
  });
}

export interface RawResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

/** A request with full control of the headers (fetch will not send a custom Host). */
export function raw(port: number, options: { method?: string; path: string; headers?: Record<string, string>; body?: string | Buffer }): Promise<RawResponse> {
  return new Promise((resolveResponse, reject) => {
    const request = httpRequest({ host: "127.0.0.1", port, method: options.method ?? "GET", path: options.path, headers: options.headers ?? {} }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => resolveResponse({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks).toString("utf8") }));
      response.on("error", reject);
    });
    request.on("error", (error: NodeJS.ErrnoException) => {
      // The daemon may close the socket after answering a too-large body; the answer still counts.
      if (error.code === "ECONNRESET" || error.code === "EPIPE") return;
      reject(error);
    });
    if (options.body !== undefined) request.write(options.body);
    request.end();
  });
}

/** Collect events until `until` returns true (the matching event included), or time out. */
export async function collect(stream: AsyncIterable<LetherEvent>, until: (event: LetherEvent, seen: LetherEvent[]) => boolean, timeoutMs = 60_000): Promise<LetherEvent[]> {
  const seen: LetherEvent[] = [];
  const iterator = stream[Symbol.asyncIterator]();
  const deadline = Date.now() + timeoutMs;
  try {
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error(`Timed out; saw ${seen.map((event) => event.type).join(", ")}`);
      let timer: NodeJS.Timeout | undefined;
      const next = await Promise.race([
        iterator.next(),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`Timed out; saw ${seen.map((event) => event.type).join(", ")}`)), remaining); }),
      ]).finally(() => clearTimeout(timer));
      if (next.done) return seen;
      seen.push(next.value);
      if (until(next.value, seen)) return seen;
    }
  } finally {
    void iterator.return?.();
  }
}

/**
 * Poll until `read` gives something. A read that throws is tried again like
 * one that gave nothing, and the last error is reported if time runs out.
 * Foundry's non-durable approval files are created and then written, so a
 * listing made between the two answers "Unexpected end of JSON input" once
 * and is right on the next call; a poll must not take that for the answer.
 */
export async function eventually<T>(read: () => T | undefined | null | false | Promise<T | undefined | null | false>, what: string, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  for (;;) {
    try {
      const value = await read();
      if (value) return value as T;
    } catch (cause) {
      lastError = cause;
    }
    if (Date.now() >= deadline) {
      const detail = lastError === undefined ? "" : ` The last read failed: ${lastError instanceof Error ? lastError.message : String(lastError)}`;
      throw new Error(`Timed out waiting for ${what}.${detail}`);
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 25));
  }
}
