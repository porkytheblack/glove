import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough, Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
import type { Message, ModelAdapter, ModelPromptResult, NotifySubscribersFunction, PromptRequest } from "glove-core";
import { runAcp, type AcpOptions } from "../src/index.js";

// ── copied from packages/lether/tests/helpers.ts and events-helpers.ts ──

/** A throwaway project. With `git`, it is a repository with one commit. */
export function tempProject(files: Record<string, string>, options: { git?: boolean } = {}): string {
  const root = mkdtempSync(join(tmpdir(), "lether-acp-test-"));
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

export function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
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

/** A model that plays a script per thread ("You are thread th_2" in the system prompt; anything else is the root). */
export class ScriptedModel implements ModelAdapter {
  readonly name: string;
  readonly transcripts: string[] = [];
  private system = "";
  private readonly position = new Map<string, number>();
  private calls = 0;

  constructor(private readonly scripts: Record<string, Step[]>, name = "scripted") {
    this.name = name;
  }

  setSystemPrompt(systemPrompt: string): void {
    this.system = systemPrompt;
  }

  async prompt(request: PromptRequest, _notify?: NotifySubscribersFunction, _signal?: AbortSignal): Promise<ModelPromptResult> {
    const thread = /You are thread (th_\d+)/.exec(this.system)?.[1] ?? "root";
    const transcript = request.messages.map(messageText).join("\n---\n");
    this.transcripts.push(transcript);
    const withResults = [...request.messages].reverse().find((message) => message.tool_results?.length);
    const view: View = { lastResult: withResults ? messageText(withResults) : "", transcript };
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

/** A ScriptedModel that streams the way a real adapter does: text in small `text_delta` chunks, a `tool_use` per call, then `model_response_complete`. */
export class StreamingModel extends ScriptedModel {
  constructor(scripts: Record<string, Step[]>, private readonly chunk = 5) {
    super(scripts, "streaming");
  }

  override async prompt(request: PromptRequest, notify?: NotifySubscribersFunction): Promise<ModelPromptResult> {
    const result = await super.prompt(request);
    const message = result.messages[0]!;
    if (notify) {
      const text = message.text ?? "";
      for (let at = 0; at < text.length; at += this.chunk) await notify("text_delta", { text: text.slice(at, at + this.chunk) });
      for (const call of message.tool_calls ?? []) await notify("tool_use", { id: call.id!, name: call.tool_name, input: call.input_args });
      await notify("model_response_complete", {
        text, ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}), stop_reason: message.tool_calls?.length ? "tool_use" : "end_turn",
        tokens_in: result.tokens_in, tokens_out: result.tokens_out,
      });
    }
    return result;
  }
}

/** A model whose first request waits until it is aborted, then plays its script. */
export class HangingModel extends ScriptedModel {
  started: Promise<void>;
  private markStarted!: () => void;
  private hung = false;

  constructor(scripts: Record<string, Step[]>) {
    super(scripts, "hanging");
    this.started = new Promise((resolve) => { this.markStarted = resolve; });
  }

  override async prompt(request: PromptRequest, notify?: NotifySubscribersFunction, signal?: AbortSignal): Promise<ModelPromptResult> {
    if (!this.hung) {
      this.hung = true;
      this.markStarted();
      await new Promise<void>((_resolve, reject) => {
        const stop = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        if (signal?.aborted) stop();
        signal?.addEventListener("abort", stop, { once: true });
      });
    }
    return super.prompt(request, notify, signal);
  }
}

// ── an in-memory ACP client on the SDK's client side ────────────────────

export type PermissionAnswer = (request: acp.RequestPermissionRequest) => acp.RequestPermissionResponse | Promise<acp.RequestPermissionResponse>;

export interface Rig {
  agent: acp.ClientContext;
  /** Every session/update, in arrival order. */
  updates: acp.SessionNotification[];
  permissions: acp.RequestPermissionRequest[];
  elicitations: acp.CreateElicitationRequest[];
  /** How the client answers an elicitation; declines until changed. */
  elicit: (request: acp.CreateElicitationRequest) => acp.CreateElicitationResponse;
  /** Everything the agent wrote to stdout, as text. */
  stdout: () => string;
  stderr: () => string;
  /** Write raw bytes to the agent's stdin. */
  raw: (text: string) => void;
  /** How the client answers permission requests; `allow` until changed. */
  answer: PermissionAnswer;
  setAnswer: (answer: PermissionAnswer) => void;
  initialize: (capabilities?: acp.ClientCapabilities) => Promise<acp.InitializeResponse>;
  newSession: (cwd: string, mcpServers?: acp.McpServer[]) => Promise<acp.NewSessionResponse>;
  prompt: (sessionId: string, text: string | acp.ContentBlock[]) => Promise<acp.PromptResponse>;
  of: (sessionId: string) => acp.SessionUpdate[];
  /** End stdin and wait for runAcp to return its exit code. */
  close: () => Promise<number>;
}

export const allow: PermissionAnswer = (request) => ({ outcome: { outcome: "selected", optionId: request.options.find((option) => option.kind === "allow_once")!.optionId } });
export const reject: PermissionAnswer = (request) => ({ outcome: { outcome: "selected", optionId: request.options.find((option) => option.kind === "reject_once")!.optionId } });

export function startRig(options: Partial<AcpOptions> & { model: AcpOptions["model"]; home: string }): Rig {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const clientIn = new PassThrough();
  const written: Buffer[] = [];
  const errors: Buffer[] = [];
  stdout.on("data", (chunk: Buffer) => { written.push(chunk); clientIn.write(chunk); });
  stdout.on("end", () => clientIn.end());
  stderr.on("data", (chunk: Buffer) => { errors.push(chunk); });
  const exit = runAcp({
    stdin, stdout, stderr, env: {}, cwd: tmpdir(),
    assemble: { semantic: false, watch: false, external: false, stateDir: tempDir("lether-acp-state-") },
    ...options,
  });

  const updates: acp.SessionNotification[] = [];
  const permissions: acp.RequestPermissionRequest[] = [];
  const elicitations: acp.CreateElicitationRequest[] = [];
  const rig = {} as Rig;
  rig.answer = allow;
  rig.elicit = () => ({ action: "decline" });
  const connection = acp.client({ name: "test-client" })
    .onRequest(acp.methods.client.session.requestPermission, async ({ params }) => {
      permissions.push(params);
      return rig.answer(params);
    })
    .onRequest(acp.methods.client.elicitation.create, async ({ params }) => {
      elicitations.push(params);
      return rig.elicit(params);
    })
    .onNotification(acp.methods.client.session.update, ({ params }) => { updates.push(params); })
    .connect(acp.ndJsonStream(Writable.toWeb(stdin) as WritableStream<Uint8Array>, Readable.toWeb(clientIn) as ReadableStream<Uint8Array>));
  const agent = connection.agent;

  Object.assign(rig, {
    agent, updates, permissions, elicitations,
    stdout: () => Buffer.concat(written).toString("utf8"),
    stderr: () => Buffer.concat(errors).toString("utf8"),
    raw: (text: string) => { stdin.write(text); },
    setAnswer: (answer: PermissionAnswer) => { rig.answer = answer; },
    initialize: (capabilities: acp.ClientCapabilities = {}) => agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: capabilities }),
    newSession: (cwd: string, mcpServers: acp.McpServer[] = []) => agent.request(acp.methods.agent.session.new, { cwd, mcpServers }),
    prompt: (sessionId: string, text: string | acp.ContentBlock[]) => agent.request(acp.methods.agent.session.prompt, {
      sessionId, prompt: typeof text === "string" ? [{ type: "text", text }] : text,
    }),
    of: (sessionId: string) => updates.filter((update) => update.sessionId === sessionId).map((update) => update.update),
    close: async () => {
      stdin.end();
      const code = await exit;
      connection.close();
      await connection.closed.catch(() => undefined);
      return code;
    },
  });
  return rig;
}

/** The agent's message text in a session's updates. */
export function agentText(updates: ReadonlyArray<acp.SessionUpdate>): string {
  return updates.flatMap((update) => (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text" ? [update.content.text] : [])).join("");
}

/** Wait until `check` holds, polling; fails after `ms`. */
export async function until(check: () => boolean, ms = 60_000, what = "a condition"): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
