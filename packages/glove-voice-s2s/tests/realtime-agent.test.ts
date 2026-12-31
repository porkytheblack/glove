// The bridge is the part that CAN be verified without provider credentials,
// so it is verified properly: a fake adapter stands in for the provider and
// every path a tool call can take is driven through it.
//
// The failure paths matter more than the happy one. In a text agent a broken
// tool call is a retry; in a voice call it is dead air with the caller
// listening, because the provider blocks until it gets a result.

import { test } from "node:test";
import assert from "node:assert/strict";
import EventEmitter from "eventemitter3";
import { z } from "zod";
import { RealtimeAgent, s2sDrivenModel } from "../src/realtime-agent";
import type { WebSocketLike } from "../src/gemini-live";
import type { S2SAdapter, S2SEvents, S2SSessionConfig } from "../src/types";

class FakeAdapter extends EventEmitter<S2SEvents> implements S2SAdapter {
  readonly mode = "transport" as const;
  readonly inputFormat = { sampleRate: 16_000, channels: 1 as const, encoding: "pcm_s16le" as const };
  connected = false;
  session?: S2SSessionConfig;
  results: Array<{ callId: string; output: unknown }> = [];
  injected: Array<{ text: string; respond?: boolean; role?: "user" | "system" }> = [];
  audioIn = 0;

  get isConnected() { return this.connected; }
  async connect(config?: S2SSessionConfig) { this.session = config; this.connected = true; }
  async disconnect() { this.connected = false; }
  sendAudio() { this.audioIn++; }
  injectText(text: string, opts?: { respond?: boolean; role?: "user" | "system" }) { this.injected.push({ text, ...opts }); }
  sendToolResult(callId: string, output: unknown) { this.results.push({ callId, output }); }
  updateSession(patch: Partial<S2SSessionConfig>) { this.session = { ...this.session, ...patch }; }
  interrupt() {}
}

test("a tool finishing after restart cannot inject context or results into the new session", async () => {
  const adapter = new FakeAdapter();
  let finish!: (value: unknown) => void;
  const toolResult = new Promise(resolve => { finish = resolve; });
  const agent = fakeAgent([{ ...okTool, run: () => toolResult }]);
  agent.getRuntimeContext = async () => [{ text: "Current context" }];
  const rt = new RealtimeAgent({ agent, adapter });
  await rt.start();
  adapter.emit("tool_call", { callId: "old", name: "check_warranty", arguments: '{"hull":"x"}' });
  await rt.stop();
  await rt.start();
  const injections = adapter.injected.length;
  finish({ status: "success", data: "old session result" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(adapter.results, []);
  assert.equal(adapter.injected.length, injections);
  await rt.stop();
});

test("failed finalization cleans listeners and permits a later start", async () => {
  const adapter = new FakeAdapter();
  let finish!: () => void;
  adapter.disconnect = async () => {
    await new Promise<void>(resolve => { finish = resolve; });
    adapter.connected = false;
    throw new Error("finalization failed");
  };
  const rt = new RealtimeAgent({ agent: fakeAgent([]), adapter });
  await rt.start();
  const stop = rt.stop();
  assert.equal(rt.stop(), stop);
  const failure = assert.rejects(stop, /finalization failed/);
  await new Promise(resolve => setImmediate(resolve));
  finish();
  await failure;
  assert.equal(adapter.listenerCount("usage"), 0);
  assert.equal(adapter.listenerCount("error"), 0);
  adapter.disconnect = async () => { adapter.connected = false; };
  await rt.start();
  assert.equal(adapter.listenerCount("tool_call"), 1);
  await rt.stop();
});

/** Minimal IGloveRunnable — only what RealtimeAgent actually reads. */
function fakeAgent(tools: any[], systemPrompt = "You are Nova.") {
  return {
    tools,
    getSystemPrompt: () => systemPrompt,
  } as any;
}

const okTool = {
  name: "check_warranty",
  description: "Check a hull's warranty.",
  input_schema: z.object({ hull: z.string() }),
  run: async (input: any) => ({ status: "success", data: { hull: input.hull, covered: true } }),
};

test("session is configured from the agent's prompt and tools", async () => {
  const adapter = new FakeAdapter();
  const rt = new RealtimeAgent({ agent: fakeAgent([okTool]), adapter });
  await rt.start();

  assert.equal(adapter.session?.instructions, "You are Nova.");
  assert.equal(adapter.session?.tools?.length, 1);
  assert.equal(adapter.session?.tools?.[0].name, "check_warranty");
  // The zod schema must have become JSON Schema the provider can read.
  assert.equal((adapter.session?.tools?.[0].parameters as any).type, "object");
  assert.ok((adapter.session?.tools?.[0].parameters as any).properties.hull);
});

test("a tool call runs the real tool and returns its result", async () => {
  const adapter = new FakeAdapter();
  const rt = new RealtimeAgent({ agent: fakeAgent([okTool]), adapter });
  await rt.start();

  adapter.emit("tool_call", { callId: "c1", name: "check_warranty", arguments: '{"hull":"KES-0007"}' });
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(adapter.results.length, 1);
  assert.equal(adapter.results[0].callId, "c1");
  assert.deepEqual((adapter.results[0].output as any).data, { hull: "KES-0007", covered: true });
});

test("excluded tools are withheld and refused if called anyway", async () => {
  const adapter = new FakeAdapter();
  const rt = new RealtimeAgent({
    agent: fakeAgent([okTool]),
    adapter,
    excludeTools: ["check_warranty"],
  });
  await rt.start();

  assert.equal(adapter.session?.tools?.length, 0);

  adapter.emit("tool_call", { callId: "c2", name: "check_warranty", arguments: "{}" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal((adapter.results[0].output as any).status, "error");
});

test("what the agent's guards refuse doesn't run, now or after the reply", async () => {
  const adapter = new FakeAdapter();
  const ran: string[] = [];
  const seen: any[] = [];
  const tool = (name: string, deferred = false) => ({ ...okTool, name, deferred, run: async () => { ran.push(name); return { status: "success", data: "ok" }; } });
  const agent = fakeAgent([tool("send_letter"), tool("hang_up", true)]);
  agent.guardToolCall = async (call: any) => {
    seen.push(call);
    return call.input.hull === "secret" ? { message: "Not with that.", data: { code: "not_accepted" } } : undefined;
  };
  const rt = new RealtimeAgent({ agent, adapter });
  await rt.start();

  for (const name of ["send_letter", "hang_up"]) adapter.emit("tool_call", { callId: name, name, arguments: '{"hull":"secret","more":1}' });
  await new Promise((r) => setTimeout(r, 10));
  adapter.emit("agent_speech_started");
  adapter.emit("agent_speech_stopped");
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(ran, []);
  assert.deepEqual(adapter.results.map(({ output }) => output), Array(2).fill({ status: "error", data: { code: "not_accepted" }, message: "Not with that." }));
  // It sees what the model wrote, and which call it is.
  assert.deepEqual({ tool: seen[0].tool.name, input: seen[0].input, id: seen[0].call.id }, { tool: "send_letter", input: { hull: "secret", more: 1 }, id: "send_letter" });
  assert.match(seen[0].call.uid, /^tc_/);

  adapter.emit("tool_call", { callId: "c3", name: "send_letter", arguments: '{"hull":"x"}' });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(ran, ["send_letter"]);
  await rt.stop();
});

// ── the three ways a call can go wrong; all must still answer ───────────────

test("an unknown tool still gets a result, not silence", async () => {
  const adapter = new FakeAdapter();
  const rt = new RealtimeAgent({ agent: fakeAgent([okTool]), adapter });
  await rt.start();

  adapter.emit("tool_call", { callId: "c3", name: "nope", arguments: "{}" });
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(adapter.results.length, 1, "provider was left waiting — this is dead air");
  assert.match((adapter.results[0].output as any).message, /Unknown tool/);
});

test("malformed arguments still get a result", async () => {
  const adapter = new FakeAdapter();
  const rt = new RealtimeAgent({ agent: fakeAgent([okTool]), adapter });
  await rt.start();

  adapter.emit("tool_call", { callId: "c4", name: "check_warranty", arguments: "{not json" });
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(adapter.results.length, 1);
  assert.match((adapter.results[0].output as any).message, /valid JSON/);
});

test("schema-invalid arguments are rejected before the tool runs", async () => {
  const adapter = new FakeAdapter();
  let ran = false;
  const tool = { ...okTool, run: async () => { ran = true; return { status: "success" }; } };
  const rt = new RealtimeAgent({ agent: fakeAgent([tool]), adapter });
  await rt.start();

  adapter.emit("tool_call", { callId: "c5", name: "check_warranty", arguments: '{"hull":42}' });
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(ran, false, "tool ran with input its own schema rejects");
  assert.match((adapter.results[0].output as any).message, /Invalid arguments/);
});

test("a throwing tool still gets a result the model can speak", async () => {
  const adapter = new FakeAdapter();
  const tool = { ...okTool, run: async () => { throw new Error("database is down"); } };
  const rt = new RealtimeAgent({ agent: fakeAgent([tool]), adapter });
  rt.on("error", () => {});
  await rt.start();

  adapter.emit("tool_call", { callId: "c6", name: "check_warranty", arguments: '{"hull":"x"}' });
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(adapter.results.length, 1);
  assert.match((adapter.results[0].output as any).message, /database is down/);
});

test("renderData and summary plumbing never reach the provider", async () => {
  const adapter = new FakeAdapter();
  const tool = {
    ...okTool,
    run: async () => ({
      status: "success",
      data: { covered: true },
      renderData: { email: "secret@example.com" },
      summary: "checked warranty",
      generateSummaryArgs: { hull: "x" },
    }),
  };
  const rt = new RealtimeAgent({ agent: fakeAgent([tool]), adapter });
  const finished: unknown[] = [];
  rt.on("tool_finished", (_n, out) => finished.push(out));
  await rt.start();

  adapter.emit("tool_call", { callId: "c7", name: "check_warranty", arguments: '{"hull":"x"}' });
  await new Promise((r) => setTimeout(r, 10));

  const wire = adapter.results[0].output as any;
  assert.equal(wire.renderData, undefined, "renderData is client-only, same as the model adapters");
  assert.equal(wire.summary, undefined);
  assert.equal(wire.generateSummaryArgs, undefined);
  assert.deepEqual(wire.data, { covered: true });
  // The host-side event still carries the full result.
  assert.deepEqual((finished[0] as any).renderData, { email: "secret@example.com" });
});

test("stop() removes only its own listeners — the host's stay attached", async () => {
  const adapter = new FakeAdapter();
  const rt = new RealtimeAgent({ agent: fakeAgent([]), adapter });
  const hostAudio: number[] = [];
  adapter.on("audio", (pcm) => hostAudio.push(pcm.length));
  await rt.start();
  await rt.stop();

  adapter.emit("audio", new Int16Array(4), adapter.inputFormat);
  assert.deepEqual(hostAudio, [4], "host's audio wiring must survive a stop/start cycle");
  assert.equal(adapter.listenerCount("tool_call"), 0, "bridge listeners must be gone");
});

test("transcripts surface, and injection reaches the adapter", async () => {
  const adapter = new FakeAdapter();
  const rt = new RealtimeAgent({ agent: fakeAgent([]), adapter });
  const said: string[] = [];
  rt.on("user_said", (t) => said.push(t));
  await rt.start();

  adapter.emit("user_transcript", "partial", false);
  adapter.emit("user_transcript", "the whole sentence", true);
  assert.deepEqual(said, ["the whole sentence"], "partials must not be logged as utterances");

  rt.inject("the lookup finished: covered until 2031", { respond: true });
  assert.equal(adapter.injected[0].respond, true);
});

test("the adapter derives from a config-carrying s2sDrivenModel — no explicit adapter", async () => {
  const sent: unknown[] = [];
  let message: ((ev: unknown) => void) | undefined;
  const socket: WebSocketLike = {
    readyState: 1,
    send: (d: string | ArrayBufferLike) => {
      sent.push(JSON.parse(String(d)));
      if (sent.length === 1) queueMicrotask(() => message?.({ data: '{"setupComplete":{}}' }));
    },
    close() {},
    addEventListener(type: string, fn: (ev: unknown) => void) {
      if (type === "open") queueMicrotask(() => fn({}));
      if (type === "message") message = fn;
    },
  };
  const agent = {
    ...fakeAgent([okTool], "You are Nova."),
    model: s2sDrivenModel({
      label: "derived",
      provider: "gemini",
      apiKey: "test-key",
      voice: "Puck",
      socketFactory: () => socket,
    }),
  };

  const rt = new RealtimeAgent({ agent });
  assert.equal(rt.mode, "transport", "derived adapter should be Gemini transport");
  await rt.start();
  await new Promise((r) => setTimeout(r, 5));

  const setup = (sent[0] as any).setup;
  assert.equal(setup.systemInstruction.parts[0].text, "You are Nova.");
  assert.equal(setup.tools[0].functionDeclarations[0].name, "check_warranty");
  assert.equal(
    setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName,
    "Puck",
  );
});

test("no adapter and no config-carrying model is a construction-time error", () => {
  assert.throws(
    () => new RealtimeAgent({ agent: fakeAgent([okTool]) }),
    /s2sDrivenModel/,
    "the error must point at the two ways to supply a session",
  );
});

test("the placeholder still fails loudly if Glove's loop runs", async () => {
  await assert.rejects(
    () => s2sDrivenModel("front").prompt(undefined as never, undefined as never),
    /"front".*placeholder/s,
  );
});

test("refreshSession re-sends tools folded after start", async () => {
  const adapter = new FakeAdapter();
  const tools = [okTool];
  const rt = new RealtimeAgent({ agent: fakeAgent(tools), adapter });
  await rt.start();
  assert.equal(adapter.session?.tools?.length, 1);

  tools.push({ ...okTool, name: "book_service" });
  rt.refreshSession();
  assert.equal(adapter.session?.tools?.length, 2);
});

test("runtime context is injected silently at start and after tools without rewriting instructions", async () => {
  const adapter = new FakeAdapter();
  let text = "GOALS: collect email";
  const agent = {
    tools: [{ name: "advance", description: "Advance", input_schema: z.object({}), run: async () => { text = "GOALS: complete"; return { status: "success", data: "done" }; } }],
    getSystemPrompt: () => "Stable voice instructions",
    getRuntimeContext: async () => [{ sender: "user", text }],
  };
  const rt = new RealtimeAgent({ agent: agent as never, adapter });
  await rt.start();
  assert.equal(adapter.session!.instructions, "Stable voice instructions");
  assert.equal(adapter.injected[0].respond, false);
  assert.match(adapter.injected[0].text, /collect email/);
  adapter.emit("tool_call", { callId: "advance", name: "advance", arguments: "{}" });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(adapter.results.length, 1);
  assert.match(adapter.injected.at(-1)!.text, /GOALS: complete/);
  assert.equal(adapter.injected.at(-1)!.respond, false);
  assert.equal(adapter.session!.instructions, "Stable voice instructions");
  const count = adapter.injected.length; await rt.refreshContext(); assert.equal(adapter.injected.length, count);
  text = ""; await rt.refreshContext(); assert.match(adapter.injected.at(-1)!.text, /No active runtime context/);
  await rt.stop();
});

test("a failed initial context read cleans up and allows a fresh start", async () => {
  const adapter = new FakeAdapter();
  let fail = true;
  const agent = { ...fakeAgent([]), getRuntimeContext: async () => {
    if (fail) throw new Error("context unavailable");
    return [{ sender: "user", text: "Current goals" }];
  } };
  const rt = new RealtimeAgent({ agent, adapter });
  await assert.rejects(rt.start(), /context unavailable/);
  assert.equal(adapter.connected, false);
  assert.equal(adapter.listenerCount("tool_call"), 0);
  fail = false;
  await rt.start();
  assert.equal(adapter.connected, true);
  assert.equal(adapter.listenerCount("tool_call"), 1);
  assert.match(adapter.injected.at(-1)!.text, /Current goals/);
  await rt.stop();
});

test("context read failure after a committed tool preserves the successful result", async () => {
  const adapter = new FakeAdapter();
  let fail = false;
  const agent = { ...fakeAgent([{ ...okTool, run: async () => {
    fail = true;
    return { status: "success", data: "committed" };
  } }]), getRuntimeContext: async () => {
    if (fail) throw new Error("context unavailable");
    return [];
  } };
  const rt = new RealtimeAgent({ agent, adapter });
  const errors: Error[] = [];
  rt.on("error", error => errors.push(error));
  await rt.start();
  adapter.emit("tool_call", { callId: "committed", name: "check_warranty", arguments: '{"hull":"test"}' });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /context unavailable/);
  assert.deepEqual(adapter.results, [{ callId: "committed", output: { status: "success", data: "committed" } }]);
  await rt.stop();
});

test("inject passes a system role through to the adapter", async () => {
  const adapter = new FakeAdapter();
  const agent = new RealtimeAgent({ agent: fakeAgent([]), adapter });
  agent.inject("Product notice.", { respond: true, role: "system" });
  agent.inject("Caller words.", { respond: true });
  assert.deepEqual(adapter.injected, [
    { text: "Product notice.", respond: true, role: "system" },
    { text: "Caller words.", respond: true },
  ]);
});

// ── deferred tools ──────────────────────────────────────────────────────────

const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

function endCallAgent(run?: () => Promise<unknown>) {
  const ran: string[] = [];
  const endCall = {
    name: "end_call",
    description: "End the call once you have said goodbye.",
    input_schema: z.object({ reason: z.string() }),
    deferred: true,
    run: run ?? (async (input: any) => { ran.push(`end_call ${input.reason}`); return { status: "success", data: "The call ended." }; }),
  };
  return { ran, agent: fakeAgent([okTool, endCall]) };
}

test("a deferred tool is acknowledged at once and runs after the agent's reply", async () => {
  const adapter = new FakeAdapter();
  const { ran, agent } = endCallAgent();
  const phases: string[] = [];
  const rt = new RealtimeAgent({ agent, adapter, onToolCall: (name, phase) => phases.push(`${name} ${phase}`) });
  await rt.start();

  // The agent is mid-sentence when it calls the tool.
  adapter.emit("agent_speech_started");
  adapter.emit("tool_call", { callId: "c1", name: "end_call", arguments: '{"reason":"done"}' });
  await flush();
  assert.equal(adapter.results.length, 1, "the model is answered, so it can go on to say goodbye");
  assert.match(String((adapter.results[0].output as any).data), /^Queued: end_call runs once this turn ends/);
  assert.deepEqual(phases, []);

  // That sentence ending is not the reply to the acknowledgement.
  adapter.emit("agent_speech_stopped");
  await flush();
  assert.deepEqual(ran, []);

  adapter.emit("agent_speech_started");
  await flush();
  assert.deepEqual(ran, [], "not while the goodbye is being spoken");
  adapter.emit("agent_speech_stopped");
  await flush();

  assert.deepEqual(ran, ["end_call done"]);
  assert.deepEqual(phases, ["end_call start", "end_call done"]);
  assert.equal(adapter.results.length, 1, "no second tool result for a call already answered");
  const told = adapter.injected.at(-1)!;
  assert.equal(told.respond, false);
  assert.equal(told.role, "system");
  assert.match(told.text, /<deferred_tool_result tool="end_call" call_id="c1" status="success">\nThe call ended\./);
  await rt.stop();
});

test("a caller who interrupts the reply keeps the call: the deferred tool is dropped", async () => {
  const adapter = new FakeAdapter();
  const { ran, agent } = endCallAgent();
  const rt = new RealtimeAgent({ agent, adapter });
  await rt.start();

  adapter.emit("tool_call", { callId: "c1", name: "end_call", arguments: '{"reason":"done"}' });
  await flush();
  adapter.emit("agent_speech_started");
  adapter.emit("interrupted");
  adapter.emit("agent_speech_stopped");
  await flush();

  assert.deepEqual(ran, []);
  assert.match(adapter.injected.at(-1)!.text, /status="aborted">\nDid not run: the caller interrupted/);
  // Nothing is left queued for a later reply.
  adapter.emit("agent_speech_started");
  adapter.emit("agent_speech_stopped");
  await flush();
  assert.deepEqual(ran, []);
  await rt.stop();
});

/** Two deferred tools; the first waits until the test lets it finish. */
function twoQueuedAgent() {
  const ran: string[] = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const tool = (name: string, run: () => Promise<void>) => ({
    name,
    description: name,
    input_schema: z.object({}),
    deferred: true,
    run: async () => { ran.push(`${name} started`); await run(); ran.push(`${name} finished`); return { status: "success", data: "ok" }; },
  });
  return { ran, release, agent: fakeAgent([tool("transfer_call", () => held), tool("leave_call", async () => {})]) };
}

test("an interruption while a queued call runs drops the calls behind it", async () => {
  const adapter = new FakeAdapter();
  const { ran, release, agent } = twoQueuedAgent();
  const rt = new RealtimeAgent({ agent, adapter });
  await rt.start();

  adapter.emit("tool_call", { callId: "c1", name: "transfer_call", arguments: "{}" });
  adapter.emit("tool_call", { callId: "c2", name: "leave_call", arguments: "{}" });
  await flush();
  adapter.emit("agent_speech_started");
  adapter.emit("agent_speech_stopped");
  await flush();
  assert.deepEqual(ran, ["transfer_call started"]);

  // The caller speaks while the transfer is in progress.
  adapter.emit("interrupted");
  release();
  await flush();

  assert.deepEqual(ran, ["transfer_call started", "transfer_call finished"], "leave_call never starts");
  assert.ok(adapter.injected.some((told) => /tool="leave_call" call_id="c2" status="aborted"/.test(told.text)));
  await rt.stop();
});

test("a call queued while another runs waits its turn", async () => {
  const adapter = new FakeAdapter();
  const { ran, release, agent } = twoQueuedAgent();
  const rt = new RealtimeAgent({ agent, adapter });
  await rt.start();

  adapter.emit("tool_call", { callId: "c1", name: "transfer_call", arguments: "{}" });
  await flush();
  adapter.emit("agent_speech_started");
  adapter.emit("agent_speech_stopped");
  await flush();
  assert.deepEqual(ran, ["transfer_call started"]);

  // The model calls the second tool and replies to it while the first still runs.
  adapter.emit("tool_call", { callId: "c2", name: "leave_call", arguments: "{}" });
  await flush();
  adapter.emit("agent_speech_started");
  adapter.emit("agent_speech_stopped");
  await flush();
  assert.deepEqual(ran, ["transfer_call started"], "not before the first has finished");

  release();
  await flush();
  assert.deepEqual(ran, ["transfer_call started", "transfer_call finished", "leave_call started", "leave_call finished"]);
  await rt.stop();
});

test("a deferred tool runs anyway when the model says nothing after the acknowledgement", async () => {
  const adapter = new FakeAdapter();
  const { ran, agent } = endCallAgent();
  const rt = new RealtimeAgent({ agent, adapter, deferredToolReplyMs: 30 });
  await rt.start();

  adapter.emit("tool_call", { callId: "c1", name: "end_call", arguments: '{"reason":"done"}' });
  await flush();
  assert.deepEqual(ran, []);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(ran, ["end_call done"]);
  await rt.stop();
});

test("a deferred tool can end the call, and a bad input is still refused at once", async () => {
  const adapter = new FakeAdapter();
  let rt!: RealtimeAgent;
  const { agent } = endCallAgent(async () => { await rt.stop(); return { status: "success", data: "ended" }; });
  rt = new RealtimeAgent({ agent, adapter });
  await rt.start();

  adapter.emit("tool_call", { callId: "bad", name: "end_call", arguments: '{"reason":7}' });
  await flush();
  assert.equal((adapter.results[0].output as any).status, "error");

  adapter.emit("tool_call", { callId: "c1", name: "end_call", arguments: '{"reason":"done"}' });
  await flush();
  const injected = adapter.injected.length;
  adapter.emit("agent_speech_started");
  adapter.emit("agent_speech_stopped");
  await flush();

  assert.equal(adapter.connected, false, "the tool hung up");
  assert.equal(adapter.injected.length, injected, "nothing is said into a call that has ended");
});

test("a tool is told which call it runs for, and a deferred one keeps that call until it runs", async () => {
  const adapter = new FakeAdapter();
  const seen: any[] = [];
  const tool = (name: string, deferred = false) => ({
    name,
    description: name,
    deferred,
    input_schema: z.object({}),
    run: async (_input: any, _handOver: any, _signal: any, _selection: any, call: any) => {
      seen.push(call);
      return { status: "success", data: "ok" };
    },
  });
  const rt = new RealtimeAgent({ agent: fakeAgent([tool("look_up"), tool("hang_up", true)]), adapter });
  await rt.start();

  // The provider repeats its id from one call to the next.
  adapter.emit("tool_call", { callId: "c1", name: "look_up", arguments: "{}" });
  await new Promise((r) => setTimeout(r, 10));
  adapter.emit("tool_call", { callId: "c1", name: "look_up", arguments: "{}" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(seen.length, 2);
  assert.match(seen[0].uid, /^tc_/);
  assert.notEqual(seen[0].uid, seen[1].uid);
  assert.deepEqual({ id: seen[0].id, name: seen[0].name }, { id: "c1", name: "look_up" });

  adapter.emit("tool_call", { callId: "c2", name: "hang_up", arguments: "{}" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(seen.length, 2, "queued, not run");
  adapter.emit("agent_speech_started");
  adapter.emit("agent_speech_stopped");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(seen.length, 3);
  assert.deepEqual({ id: seen[2].id, name: seen[2].name }, { id: "c2", name: "hang_up" });
  assert.match(seen[2].uid, /^tc_/);
  assert.ok(!seen.slice(0, 2).some((call) => call.uid === seen[2].uid));
  await rt.stop();
});

test("uids come from the agent's id source, and a source that fails still answers the provider", async () => {
  const seen: any[] = [];
  const tool = {
    name: "look_up",
    description: "Look up.",
    input_schema: z.object({}),
    run: async (_input: any, _handOver: any, _signal: any, _selection: any, call: any) => { seen.push(call); return { status: "success", data: "ok" }; },
  };
  let issued = 0;
  const asked: any[] = [];
  const agent = { ...fakeAgent([tool]), toolCallIds: { newToolCallUid: async (call: any) => { asked.push(call); return `voice-${++issued}`; } } };
  const adapter = new FakeAdapter();
  const rt = new RealtimeAgent({ agent, adapter });
  await rt.start();
  adapter.emit("tool_call", { callId: "c1", name: "look_up", arguments: "{}" });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(seen.map((call) => call.uid), ["voice-1"]);
  assert.deepEqual(asked, [{ tool_name: "look_up", input_args: {}, id: "c1" }]);
  await rt.stop();

  const failing = { ...fakeAgent([tool]), toolCallIds: { newToolCallUid: async () => { throw new Error("the id service is down"); } } };
  const second = new FakeAdapter();
  const rt2 = new RealtimeAgent({ agent: failing, adapter: second });
  await rt2.start();
  second.emit("tool_call", { callId: "c2", name: "look_up", arguments: "{}" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(seen.length, 1, "the tool did not run");
  assert.equal(second.results.length, 1);
  assert.match((second.results[0].output as any).message, /could not be given an id: the id service is down/);
  await rt2.stop();
});
