import { test } from "node:test";
import assert from "node:assert/strict";
import { ElevenLabsRealtimeAdapter, type ElevenLabsRealtimeConfig } from "../src/adapters/elevenlabs-realtime";
import { createRealtimeAdapter } from "../src/create-adapter";
import type { RealtimeEvent } from "../src/types";
import { int16ToBase64 } from "../src/wire";
import { FakeSocket, tick } from "./fakes";

type Mint = { url: string; headers: Record<string, string>; body: any };

/** An adapter on a fake ElevenLabs: a mint endpoint and a socket that acknowledges session.update. */
function setup(config: Partial<ElevenLabsRealtimeConfig> = {}, mintResponse?: () => Response) {
  const sockets: FakeSocket[] = [];
  const mints: Mint[] = [];
  const adapter = new ElevenLabsRealtimeAdapter({
    getToken: () => "xi-test",
    fetch: (async (url: string, init: RequestInit) => {
      mints.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
      return mintResponse?.() ?? Response.json({ value: "secret-1", expires_at: 1, session: {} });
    }) as unknown as typeof fetch,
    socketFactory: (url, protocols) => {
      const socket = new FakeSocket(url, (message, s) => {
        if (message.type === "session.update") queueMicrotask(() => s.receive({ type: "session.updated", session: {} }));
      }, protocols);
      sockets.push(socket);
      return socket;
    },
    ...config,
  });
  const events: RealtimeEvent[] = [];
  adapter.subscribe((event) => events.push(event));
  return { adapter, sockets, mints, events, socket: () => sockets.at(-1)! };
}

const tools = [{ name: "lookup", description: "Look up an order.", parameters: { type: "object", properties: { id: { type: "string" } } } }];

test("an API key mints a client secret with the session, and only the secret rides the socket", async () => {
  const { adapter, mints, socket, events } = setup({ voice: "brian" });
  await adapter.open({ instructions: "Be brief.", tools });

  assert.equal(mints.length, 1);
  assert.equal(mints[0]!.url, "https://api.elevenlabs.io/v1/convai/realtime/client_secrets");
  assert.equal(mints[0]!.headers["xi-api-key"], "xi-test");
  assert.equal("Authorization" in mints[0]!.headers, false, "the mint refuses a Bearer header");
  assert.deepEqual(mints[0]!.body.expires_after, { anchor: "created_at", seconds: 600 });
  const minted = mints[0]!.body.session;
  assert.equal(minted.type, "realtime");
  assert.equal(minted.model, "eleven_realtime_v1_mini");
  assert.equal(minted.instructions, "Be brief.");
  assert.equal(minted.tools[0].name, "lookup");

  const s = socket();
  assert.equal(s.url, "wss://api.elevenlabs.io/v1/convai/realtime", "the model is in the session, not the URL");
  assert.deepEqual(s.extra, ["realtime", "openai-insecure-api-key.secret-1"]);
  assert.equal(JSON.stringify(s.extra).includes("xi-test"), false, "the API key never reaches the socket");
  assert.deepEqual(s.ofType("session.update")[0].session, minted, "the minted session follows as session.update");
  assert.deepEqual(events.at(-1), { type: "session.opened", resumed: false });
  assert.equal(adapter.provider, "elevenlabs");
  assert.equal(adapter.model, "eleven_realtime_v1_mini");
  await adapter.close();
});

test("the session uses only the fields ElevenLabs accepts", async () => {
  const { adapter, socket } = setup({
    model: "eleven_realtime_v1_max",
    language: "pt-br",
    pacing: "bursty",
    temperature: 0.4,
    maxDurationSeconds: 1800,
    maxResponseOutputTokens: 2048,
    toolResponseTimeoutSecs: -1,
    turnDetection: { eagerness: "low", interrupt_response: false },
  });
  await adapter.open({ instructions: "Hi.", tools, voice: "default" });
  const session = socket().ofType("session.update")[0].session;
  assert.equal(session.model, "eleven_realtime_v1_max");
  assert.deepEqual(session.output_modalities, ["audio"]);
  assert.equal(session.temperature, 0.4);
  assert.equal(session.max_duration_seconds, 1800);
  assert.equal(session.max_response_output_tokens, 2048);
  assert.deepEqual(session.audio.input, {
    format: { type: "audio/pcm", rate: 24_000 },
    turn_detection: { type: "semantic_vad", eagerness: "low", interrupt_response: false },
    transcription: { language: "pt-br" },
    pacing: "bursty",
  });
  assert.deepEqual(session.audio.output, { format: { type: "audio/pcm" }, voice: "default" });
  assert.deepEqual(session.tools[0], {
    type: "function",
    name: "lookup",
    description: "Look up an order.",
    parameters: tools[0]!.parameters,
    response_timeout_secs: -1,
  });
  assert.equal(session.tool_choice, "auto");
  await adapter.close();
});

test("the defaults send no transcription model, noise reduction or tool timeout", async () => {
  const { adapter, socket } = setup();
  await adapter.open({ tools });
  const session = socket().ofType("session.update")[0].session;
  assert.deepEqual(session.audio.input, { format: { type: "audio/pcm", rate: 24_000 }, turn_detection: { type: "semantic_vad" } });
  assert.deepEqual(session.audio.output, { format: { type: "audio/pcm" } });
  assert.equal("response_timeout_secs" in session.tools[0], false);
  assert.equal("max_duration_seconds" in session, false);
  adapter.setTools([]);
  adapter.setInstructions("Now be formal.");
  const patches = socket().ofType("session.update").slice(1).map((m) => m.session);
  assert.deepEqual(patches, [
    { type: "realtime", tools: [], tool_choice: "auto" },
    { type: "realtime", instructions: "Now be formal." },
  ]);
  await adapter.close();
});

test("getClientSecret supplies the secret and gets the session to mint with", async () => {
  const seen: Record<string, unknown>[] = [];
  const { adapter, mints, socket } = setup({
    getToken: undefined,
    getClientSecret: (session) => {
      seen.push(session);
      return "secret-from-server";
    },
  });
  await adapter.open({ instructions: "Be brief.", tools });
  assert.equal(mints.length, 0, "the adapter does not mint when the secret is supplied");
  assert.equal((seen[0] as any).instructions, "Be brief.");
  assert.equal((seen[0] as any).tools[0].name, "lookup");
  assert.deepEqual(socket().extra, ["realtime", "openai-insecure-api-key.secret-from-server"]);
  await adapter.close();
});

test("a refused mint fails the open with the status, before any socket", async () => {
  const { adapter, sockets } = setup({}, () => new Response('{"detail":"invalid api key"}', { status: 401 }));
  await assert.rejects(adapter.open({}), /refused to mint a client secret \(401\): .*invalid api key/);
  assert.equal(sockets.length, 0);
  assert.equal(adapter.isOpen, false);
});

test("a mint without a value fails the open", async () => {
  const { adapter } = setup({}, () => Response.json({ expires_at: 1 }));
  await assert.rejects(adapter.open({}), /no `value`/);
});

test("the API key is never used to mint in a browser", async () => {
  const { adapter, mints } = setup();
  (globalThis as { window?: unknown }).window = {};
  try {
    await assert.rejects(adapter.open({}), /must stay on a server/);
  } finally {
    delete (globalThis as { window?: unknown }).window;
  }
  assert.equal(mints.length, 0);
});

test("close codes during setup say what ElevenLabs means by them", async () => {
  for (const [code, pattern] of [[4003, /not enabled for this ElevenLabs workspace/], [4001, /rejected the client secret/]] as const) {
    const sockets: FakeSocket[] = [];
    const adapter = new ElevenLabsRealtimeAdapter({
      getClientSecret: () => "secret",
      socketFactory: (url, protocols) => {
        const socket = new FakeSocket(url, (message, s) => {
          if (message.type === "session.update") queueMicrotask(() => s.drop(code, ""));
        }, protocols);
        sockets.push(socket);
        return socket;
      },
    });
    await assert.rejects(adapter.open({}), pattern);
  }
});

test("only the documented surface is claimed: no images, no in-place compaction, keyed injections append", async () => {
  const { adapter, socket } = setup();
  await adapter.open({ history: [{ role: "user", text: "earlier" }] });
  const s = socket();
  assert.deepEqual(adapter.capabilities.input, ["audio", "text"]);
  assert.deepEqual(adapter.capabilities.output, ["audio"]);
  assert.equal(adapter.capabilities.context.supersede, false);
  assert.deepEqual(adapter.capabilities.compaction, { native: true, apply: "none", summarize: false });
  assert.equal(s.ofType("conversation.item.create")[0].item.content[0].text, "earlier", "history is seeded as items");

  assert.throws(() => adapter.sendMedia({ kind: "image", mimeType: "image/png", data: "AA==" }), /audio and text only/);
  adapter.inject({ kind: "context", text: "balance: 10", key: "account" });
  adapter.inject({ kind: "context", text: "balance: 20", key: "account" });
  assert.equal(s.ofType("conversation.item.delete").length, 0);
  assert.equal(s.ofType("conversation.item.create").filter((m) => m.item.role === "system").length, 2);
  assert.equal(await adapter.compact({ summary: "so far" }), "unsupported");
  assert.equal(s.ofType("conversation.item.delete").length, 0);
  await assert.rejects(adapter.summarize("Summarize."), /can't summarize/);
  await adapter.close();
});

test("conversationEditing turns on OpenAI's item editing", async () => {
  const { adapter, socket, events } = setup({ conversationEditing: true });
  await adapter.open({});
  const s = socket();
  assert.equal(adapter.capabilities.context.supersede, true);
  assert.equal(adapter.capabilities.compaction.apply, "in_place");
  adapter.inject({ kind: "context", text: "balance: 10", key: "account" });
  const first = s.ofType("conversation.item.create")[0].item.id;
  s.receive({ type: "conversation.item.added", item: { id: first } });
  adapter.inject({ kind: "context", text: "balance: 20", key: "account" });
  assert.deepEqual(s.ofType("conversation.item.delete").map((m) => m.item_id), [first]);
  assert.equal(await adapter.compact({ summary: "so far" }), "in_place");
  assert.ok(events.some((e) => e.type === "context.compacted"));
  await adapter.close();
});

test("a barge-in is left to ElevenLabs; a host interrupt cancels the reply in flight", async () => {
  const { adapter, socket, events } = setup();
  await adapter.open({});
  const s = socket();

  // Nothing is in flight: an interrupt has nothing to cancel.
  adapter.interrupt();
  assert.equal(s.ofType("response.cancel").length, 0);

  s.receive({ type: "response.created", response: { id: "r1" } });
  s.receive({ type: "response.output_audio.delta", response_id: "r1", item_id: "i1", delta: int16ToBase64(new Int16Array(2400)) });
  const audio = events.find((e) => e.type === "output.audio");
  assert.ok(audio && audio.type === "output.audio" && audio.format.sampleRate === 24_000 && audio.pcm.length === 2400);

  events.length = 0;
  s.receive({ type: "input_audio_buffer.speech_started" });
  assert.deepEqual(events.map((e) => e.type), ["input.speech_started", "interrupted", "output.speech_stopped"]);
  assert.equal(s.ofType("response.cancel").length, 0, "interrupt_response is the provider's");
  assert.equal(s.ofType("conversation.item.truncate").length, 0);

  s.receive({ type: "response.done", response: { id: "r1", status: "cancelled", status_details: { reason: "turn_detected" } } });
  s.receive({ type: "input_audio_buffer.speech_stopped" });
  s.receive({ type: "response.created", response: { id: "r2" } });
  adapter.interrupt();
  assert.equal(s.ofType("response.cancel").length, 1);
  assert.equal(s.ofType("conversation.item.truncate").length, 0);
  await adapter.close();
});

test("tool calls, transcripts and typed turns run as on OpenAI Realtime", async () => {
  const { adapter, socket, events } = setup();
  await adapter.open({ tools });
  const s = socket();

  s.receive({ type: "conversation.item.input_audio_transcription.completed", item_id: "u1", transcript: "Where is order 42?" });
  s.receive({ type: "response.created", response: { id: "r1" } });
  s.receive({ type: "response.function_call_arguments.done", response_id: "r1", call_id: "c1", name: "lookup", arguments: '{"id":"42"}' });
  assert.deepEqual(events.find((e) => e.type === "tool.call"), { type: "tool.call", callId: "c1", name: "lookup", arguments: '{"id":"42"}' });
  adapter.sendToolResult({ callId: "c1", name: "lookup", output: { status: "shipped" } });
  assert.equal(s.ofType("response.create").length, 0, "the reply waits for the response that asked");
  s.receive({ type: "response.done", response: { id: "r1", status: "completed" } });
  assert.equal(s.ofType("response.create").length, 1);
  const output = s.ofType("conversation.item.create").find((m) => m.item.type === "function_call_output");
  assert.deepEqual({ call_id: output.item.call_id, output: output.item.output }, { call_id: "c1", output: '{"status":"shipped"}' });

  s.receive({ type: "response.created", response: { id: "r2" } });
  s.receive({ type: "response.output_audio_transcript.delta", response_id: "r2", item_id: "a1", delta: "It " });
  s.receive({ type: "response.output_audio_transcript.done", response_id: "r2", item_id: "a1", transcript: "It shipped." });
  s.receive({ type: "response.done", response: { id: "r2", status: "completed" } });
  assert.ok(events.some((e) => e.type === "input.transcript" && e.final && e.text === "Where is order 42?"));
  assert.ok(events.some((e) => e.type === "output.transcript" && e.final && e.text === "It shipped."));
  const done = events.filter((e) => e.type === "response.done").at(-1);
  assert.ok(done && done.type === "response.done" && done.status === "completed" && done.usage === undefined, "usage is optional");

  adapter.sendText("And order 43?");
  await tick();
  assert.equal(s.ofType("conversation.item.create").at(-1).item.content[0].text, "And order 43?");
  assert.equal(s.ofType("response.create").length, 2);
  await adapter.close();
});

test("the end of the session's time is reported as an unexpected close, so the session reconnects", async () => {
  const { adapter, socket, events } = setup();
  await adapter.open({});
  socket().drop(1000, "");
  assert.deepEqual(events.at(-1), { type: "session.closed", expected: false, reason: "closed (1000)" });
  assert.equal(adapter.isOpen, false);
});

test("the factory builds it from an explicit key, the environment, or a supplied secret", () => {
  const explicit = createRealtimeAdapter({ provider: "elevenlabs", apiKey: "xi-test", model: "eleven_realtime_v1_max" });
  assert.ok(explicit instanceof ElevenLabsRealtimeAdapter);
  assert.equal(explicit.model, "eleven_realtime_v1_max");

  assert.ok(createRealtimeAdapter({ provider: "elevenlabs", getClientSecret: () => "secret" }) instanceof ElevenLabsRealtimeAdapter);

  const saved = { ...process.env };
  try {
    for (const name of ["REALTIME_PROVIDER", "REALTIME_MODEL", "REALTIME_VOICE", "OPENAI_API_KEY", "GEMINI_API_KEY", "ELEVENLABS_API_KEY"]) delete process.env[name];
    assert.throws(() => createRealtimeAdapter({ provider: "elevenlabs" }), /ELEVENLABS_API_KEY is not set/);
    process.env.ELEVENLABS_API_KEY = "xi-env";
    assert.equal(createRealtimeAdapter().provider, "elevenlabs", "the only key present picks the provider");
    process.env.OPENAI_API_KEY = "sk-env";
    assert.equal(createRealtimeAdapter().provider, "openai", "an OpenAI key still wins when both are set");
  } finally {
    process.env = saved;
  }
});

test("without a key or a secret the adapter refuses to be built", () => {
  assert.throws(() => new ElevenLabsRealtimeAdapter({}), /needs getToken .* or getClientSecret/);
});
