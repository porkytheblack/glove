/**
 * Helpers for the terminal interface tests: a throwaway project, scripted
 * models (copied from packages/lether/tests), a real `openSurface`, and the
 * App rendered with ink-testing-library.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Message, ModelAdapter, ModelPromptResult, NotifySubscribersFunction, PromptRequest } from "glove-core";
import { render } from "ink-testing-library";
import { openSurface, type Surface } from "lether";
import { App, type AppProps } from "../src/tui/App.js";
import type { TuiController } from "../src/tui/controller.js";

export function tempProject(files: Record<string, string>, options: { git?: boolean } = {}): string {
  const root = mkdtempSync(join(tmpdir(), "lether-tui-test-"));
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

export interface SeenView {
  lastResult: string;
  transcript: string;
}

export type Step =
  | { say: string }
  | { call: string; input: Record<string, unknown> }
  | { calls: Array<{ call: string; input: Record<string, unknown> }> }
  /** Wait until the request is aborted (or `ms` pass), then fail the way an aborted adapter does. */
  | { hang: number }
  | ((view: SeenView) => Step);

function messageText(message: Message): string {
  const results = (message.tool_results ?? []).map((result) => JSON.stringify(result.result)).join("\n");
  return [message.text, results].filter(Boolean).join("\n");
}

/** Plays a script per thread (read from the system prompt); `fallback` answers once a script runs out. */
export class ScriptedModel implements ModelAdapter {
  readonly name: string;
  readonly requests: Array<{ thread: string; transcript: string; lastResult: string }> = [];
  private system = "";
  private readonly position = new Map<string, number>();
  private calls = 0;

  constructor(private readonly scripts: Record<string, Step[]>, private readonly fallback?: Step, name = "scripted") {
    this.name = name;
  }

  setSystemPrompt(systemPrompt: string): void {
    this.system = systemPrompt;
  }

  async prompt(request: PromptRequest, _notify?: NotifySubscribersFunction, signal?: AbortSignal): Promise<ModelPromptResult> {
    const thread = /You are thread (th_\d+)/.exec(this.system)?.[1] ?? "root";
    const transcript = request.messages.map(messageText).join("\n---\n");
    const withResults = [...request.messages].reverse().find((message) => message.tool_results?.length);
    const view: SeenView = { lastResult: withResults ? messageText(withResults) : "", transcript };
    this.requests.push({ thread, transcript, lastResult: view.lastResult });
    const script = this.scripts[thread];
    if (!script) throw new Error(`No script for ${thread}.`);
    const at = this.position.get(thread) ?? 0;
    this.position.set(thread, at + 1);
    let step = script[at] ?? this.fallback;
    if (!step) throw new Error(`The script for ${thread} ran out at step ${at + 1}. Last result: ${view.lastResult.slice(0, 400)}`);
    while (typeof step === "function") step = step(view);
    if ("hang" in step) {
      const ms = step.hang;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms);
        signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
      });
      const error = new Error("The request was aborted.");
      error.name = "AbortError";
      throw error;
    }
    if ("say" in step) return { messages: [{ sender: "agent", text: step.say }], tokens_in: 10, tokens_out: 2 };
    const calls = "calls" in step ? step.calls : [step];
    return {
      messages: [{ sender: "agent", text: "", tool_calls: calls.map((call) => ({ tool_name: call.call, input_args: call.input, id: `call_${++this.calls}` })) }],
      tokens_in: 10,
      tokens_out: 2,
    };
  }
}

/** Streams the reply in small `text_delta` chunks, with a pause between them, like a real adapter. */
export class StreamingModel extends ScriptedModel {
  constructor(scripts: Record<string, Step[]>, private readonly chunk = 5, private readonly pauseMs = 0) {
    super(scripts, undefined, "streaming");
  }

  override async prompt(request: PromptRequest, notify?: NotifySubscribersFunction, signal?: AbortSignal): Promise<ModelPromptResult> {
    const result = await super.prompt(request, notify, signal);
    const message = result.messages[0]!;
    if (notify) {
      const text = message.text ?? "";
      for (let at = 0; at < text.length; at += this.chunk) {
        await notify("text_delta", { text: text.slice(at, at + this.chunk) });
        if (this.pauseMs) await new Promise((resolve) => setTimeout(resolve, this.pauseMs));
      }
      for (const call of message.tool_calls ?? []) await notify("tool_use", { id: call.id!, name: call.tool_name, input: call.input_args });
      await notify("model_response_complete", {
        text, ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}), stop_reason: message.tool_calls?.length ? "tool_use" : "end_turn",
        tokens_in: result.tokens_in, tokens_out: result.tokens_out,
      });
    }
    return result;
  }
}

export async function testSurface(model: ModelAdapter, files: Record<string, string> = { "a.txt": "one\n" }): Promise<{ surface: Surface; root: string; home: string }> {
  const root = tempProject(files);
  const home = mkdtempSync(join(tmpdir(), "lether-tui-home-"));
  const surface = await openSurface({ root, home, model, persist: false, watch: false, semantic: false, trust: "trusted" });
  return { surface, root, home };
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001B\[[0-9;?]*[ -/]*[@-~]/g;

export function plain(text: string | undefined): string {
  return (text ?? "").replace(ANSI, "");
}

export interface Rendered {
  frame(): string;
  /** Every frame drawn so far, ANSI removed. */
  frames(): string[];
  write(chunk: string): Promise<void>;
  type(text: string): Promise<void>;
  enter(): Promise<void>;
  controller: TuiController;
  exits: number[];
  unmount(): void;
}

export const KEY = {
  enter: "\r",
  escape: "\u001B",
  up: "\u001B[A",
  down: "\u001B[B",
  ctrlC: "\u0003",
  ctrlT: "\u0014",
  ctrlO: "\u000F",
  tab: "\t",
  altEnter: "\u001B\r",
} as const;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function renderApp(surface: Surface, props: Partial<AppProps> = {}): Promise<Rendered> {
  let controller: TuiController | undefined;
  const exits: number[] = [];
  const app = render(
    <App surface={surface} modelLabel="scripted/test" color={false} columns={100}
      onController={(made) => { controller = made; }} onExit={(code) => { exits.push(code); }} {...props} />,
  );
  await until(() => controller !== undefined, 5000, "the controller");
  // Ink attaches its input listener in an effect; give it a moment.
  await pause(50);
  const write = async (chunk: string): Promise<void> => {
    app.stdin.write(chunk);
    await pause(40);
  };
  return {
    frame: () => plain(app.lastFrame()),
    frames: () => app.frames.map(plain),
    write,
    type: (text) => write(text),
    enter: () => write(KEY.enter),
    controller: controller!,
    exits,
    unmount: () => app.unmount(),
  };
}

/** Poll until `check` holds; fails after `ms`. */
export async function until(check: () => boolean, ms = 60_000, what = "condition"): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await pause(25);
  }
}

/** Wait for the frame to contain `text`; the error shows the last frame. */
export async function frameHas(rendered: Rendered, text: string | RegExp, ms = 60_000): Promise<string> {
  const end = Date.now() + ms;
  for (;;) {
    const frame = rendered.frame();
    if (typeof text === "string" ? frame.includes(text) : text.test(frame)) return frame;
    if (Date.now() > end) throw new Error(`timed out waiting for ${String(text)} in the frame:\n${frame}`);
    await pause(25);
  }
}
