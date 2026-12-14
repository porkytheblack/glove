import type { ToolResultData } from "glove-core";
import type { ModelAdapter, ModelPromptResult, NotifySubscribersFunction, PromptRequest } from "glove-core";
import { Gateway, Session, type LetherTool, type SessionOptions } from "../src/index.js";
import { ScriptedModel, tempProject, tempState } from "./helpers.js";

/** A scripted model that reports `cost(n)` input tokens for its n-th call (from 1). */
export class Metered implements ModelAdapter {
  private calls = 0;
  constructor(readonly inner: ScriptedModel, private readonly cost: (call: number) => number) {}
  get name(): string { return this.inner.name; }
  setSystemPrompt(prompt: string): void { this.inner.setSystemPrompt(prompt); }
  async prompt(request: PromptRequest, notify: NotifySubscribersFunction, signal?: AbortSignal): Promise<ModelPromptResult> {
    const result = await this.inner.prompt(request);
    void notify; void signal;
    return { ...result, tokens_in: this.cost(++this.calls), tokens_out: 1 };
  }
}

/** A session over a temp project, and a way to call a tool through the gateway as the model would. */
export function bench(files: Record<string, string>, options: Partial<SessionOptions> = {}) {
  const root = tempProject(files);
  const session = new Session({ root, stateDir: tempState(), mode: "auto", ...options });
  const gateway = new Gateway(session, session.root);
  const call = async <I>(tool: LetherTool<I>, input: I): Promise<ToolResultData> =>
    gateway.fold(tool).do(input, undefined as never, undefined as never);
  return { root, session, gateway, call, thread: session.root };
}

/** What the model reads from a result. */
export function text(result: ToolResultData): string {
  return String(result.status === "success" ? result.data : result.data ?? result.message);
}
