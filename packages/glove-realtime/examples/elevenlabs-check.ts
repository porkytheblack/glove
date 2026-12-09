// A live check of ElevenLabsRealtimeAdapter against the real API.
//
//   ELEVENLABS_API_KEY=... pnpm --filter glove-realtime check:elevenlabs
//
// The adapter's unit tests show it matches the documented protocol. This shows
// what ElevenLabs actually accepts: it runs one short session, prints every
// event type the provider sent, and ends with a checklist. It costs a few
// seconds of connected audio.
//
//   ELEVENLABS_REALTIME_MODEL   eleven_realtime_v1_mini (default) or _max
//   ELEVENLABS_REALTIME_VOICE   a voice; unset is the provider default
//   ELEVENLABS_CHECK_PCM        a raw 24 kHz mono s16le file to speak into the
//                               session (checks turn detection and transcripts)
//   ELEVENLABS_CHECK_EDITING=1  also probe conversationEditing (item delete,
//                               truncate, in-place compaction), which
//                               ElevenLabs does not document
//
// Typed turns stand in for speech, so no microphone is needed.

import { readFile } from "node:fs/promises";
import { ElevenLabsRealtimeAdapter } from "../src/adapters/elevenlabs-realtime";
import type { RealtimeEvent } from "../src/types";
import type { WebSocketLike } from "../src/wire";

const key = process.env.ELEVENLABS_API_KEY;
if (!key) {
  console.error("Set ELEVENLABS_API_KEY.");
  process.exit(2);
}
const editing = process.env.ELEVENLABS_CHECK_EDITING === "1";
const apiUrl = process.env.ELEVENLABS_API_URL;
const url = process.env.ELEVENLABS_REALTIME_URL;

const wire = new Map<string, number>();
const events: RealtimeEvent[] = [];
const errors: string[] = [];
const checks: Array<{ name: string; ok: boolean | "skipped"; note?: string }> = [];
let transcript = "";
let samples = 0;

const adapter = new ElevenLabsRealtimeAdapter({
  getToken: () => key,
  ...(process.env.ELEVENLABS_REALTIME_MODEL ? { model: process.env.ELEVENLABS_REALTIME_MODEL } : {}),
  ...(process.env.ELEVENLABS_REALTIME_VOICE ? { voice: process.env.ELEVENLABS_REALTIME_VOICE } : {}),
  ...(apiUrl ? { apiUrl } : {}),
  ...(url ? { url } : {}),
  conversationEditing: editing,
  toolResponseTimeoutSecs: 30,
  // Count the raw events, so the report shows the provider's own vocabulary.
  socketFactory: (target, protocols) => {
    const socket = new WebSocket(target, protocols);
    socket.addEventListener("message", (message) => {
      try {
        const type = String(JSON.parse(String(message.data)).type);
        wire.set(type, (wire.get(type) ?? 0) + 1);
      } catch { /* not JSON: counted nowhere */ }
    });
    socket.addEventListener("close", (close) => console.log(`[socket closed ${close.code}${close.reason ? ` ${close.reason}` : ""}]`));
    return socket as unknown as WebSocketLike;
  },
});

adapter.subscribe((event) => {
  events.push(event);
  if (event.type === "output.audio") samples += event.pcm.length;
  if (event.type === "output.transcript" && event.final) {
    transcript += `${event.text}\n`;
    console.log(`  agent: ${event.text}`);
  }
  if (event.type === "input.transcript" && event.final) console.log(`  heard: ${event.text}`);
  if (event.type === "tool.call") console.log(`  tool: ${event.name}(${event.arguments})`);
  if (event.type === "error") {
    errors.push(event.error.message);
    console.log(`  error: ${event.error.message}`);
  }
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what: string, test: () => boolean, timeoutMs = 30_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (test()) return true;
    await sleep(50);
  }
  console.log(`  timed out waiting for ${what}`);
  return false;
}

/** Run one step, wait for the reply it should cause, and record the result. */
async function step(name: string, act: () => void, passed: (since: RealtimeEvent[], said: string) => boolean, timeoutMs?: number) {
  console.log(`\n> ${name}`);
  const from = events.length;
  const saidFrom = transcript.length;
  const errorsFrom = errors.length;
  act();
  const ok = await until(name, () => passed(events.slice(from), transcript.slice(saidFrom)), timeoutMs);
  // Let the turn finish before the next one starts.
  await until("the reply to end", () => events.slice(from).some((e) => e.type === "response.done"), 15_000);
  await sleep(300);
  const note = errors.slice(errorsFrom).join("; ");
  checks.push({ name, ok, ...(note ? { note } : {}) });
}

// The provider expects audio at real-time pace, silence included.
const frame = new Int16Array(480);
const silence = setInterval(() => adapter.sendAudio(frame), 20);

try {
  console.log(`ElevenLabs Realtime, ${adapter.model}${editing ? ", conversationEditing on" : ""}`);
  await adapter.open({
    instructions: "You are a terse test assistant. Answer in one short sentence. Use lookup_order for anything about an order.",
    tools: [{
      name: "lookup_order",
      description: "Look up the status of an order by its id.",
      parameters: { type: "object", properties: { id: { type: "string", description: "The order id" } }, required: ["id"] },
    }],
    history: [{ role: "user", text: "My name is Maya." }, { role: "assistant", text: "Nice to meet you, Maya." }],
  });
  checks.push({ name: "mint, connect, session.update accepted", ok: true });

  await step(
    "a typed turn is answered in audio with a transcript",
    () => adapter.sendText("Say the single word ready."),
    (since, said) => since.some((e) => e.type === "output.audio") && /ready/i.test(said),
  );

  await step(
    "seeded history is known",
    () => adapter.sendText("What is my name?"),
    (_since, said) => /maya/i.test(said),
  );

  await step(
    "a function tool is called and its result is spoken",
    () => {
      const stop = adapter.subscribe((event) => {
        if (event.type !== "tool.call") return;
        stop();
        adapter.sendToolResult({ callId: event.callId, name: event.name, output: { id: "42", status: "shipped on Tuesday" } });
      });
      adapter.sendText("What is the status of order 42?");
    },
    (since, said) => since.some((e) => e.type === "tool.call") && /tuesday|shipped/i.test(said),
    45_000,
  );

  await step(
    "a silent system item reaches the model",
    () => {
      adapter.inject({ kind: "context", text: "Account note: the caller's loyalty tier is Platinum.", key: "account" });
      adapter.sendText("What is my loyalty tier?");
    },
    (_since, said) => /platinum/i.test(said),
  );

  await step(
    "instructions change mid-session",
    () => {
      adapter.setInstructions("You are a terse test assistant. End every answer with the word over.");
      adapter.sendText("Say hello.");
    },
    (_since, said) => /over\W*$/i.test(said.trim()),
  );

  await step(
    "a host interrupt stops the reply",
    () => {
      const stop = adapter.subscribe((event) => {
        if (event.type !== "output.audio") return;
        stop();
        setTimeout(() => adapter.interrupt(), 400);
      });
      adapter.sendText("Count slowly from one to thirty.");
    },
    (since) => since.some((e) => e.type === "interrupted") && since.some((e) => e.type === "response.done" && e.status !== "completed"),
  );

  if (editing) {
    await step(
      "a keyed injection replaces the previous one (conversation.item.delete)",
      () => {
        adapter.inject({ kind: "context", text: "Account note: the caller's loyalty tier is Bronze.", key: "account" });
        adapter.sendText("What is my loyalty tier now? Name one tier only.");
      },
      (_since, said) => /bronze/i.test(said) && !/platinum/i.test(said),
    );
    console.log("\n> compaction in place");
    const errorsFrom = errors.length;
    const outcome = await adapter.compact({ summary: "The caller is Maya. Order 42 shipped on Tuesday.", recent: [] });
    await sleep(1500);
    const note = errors.slice(errorsFrom).join("; ");
    checks.push({ name: "compact() rewrites the conversation in place", ok: outcome === "in_place" && !note, ...(note ? { note } : {}) });
  } else {
    checks.push({ name: "conversationEditing (item delete, truncate, compaction)", ok: "skipped", note: "set ELEVENLABS_CHECK_EDITING=1" });
  }

  const pcmPath = process.env.ELEVENLABS_CHECK_PCM;
  if (pcmPath) {
    const bytes = await readFile(pcmPath);
    const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
    await step(
      "spoken audio is detected, transcribed and answered",
      () => {
        void (async () => {
          clearInterval(silence);
          for (let at = 0; at < pcm.length; at += 480) {
            adapter.sendAudio(pcm.subarray(at, at + 480));
            await sleep(20);
          }
          for (let i = 0; i < 150; i++) {
            adapter.sendAudio(frame);
            await sleep(20);
          }
        })();
      },
      (since) =>
        since.some((e) => e.type === "input.speech_started") &&
        since.some((e) => e.type === "input.transcript" && e.final) &&
        since.some((e) => e.type === "output.audio"),
      60_000,
    );
  } else {
    checks.push({ name: "spoken audio (turn detection, input transcript)", ok: "skipped", note: "set ELEVENLABS_CHECK_PCM" });
  }

  const usage = events.find((e) => e.type === "response.done" && e.usage);
  checks.push({
    name: "response.done reports token usage",
    ok: Boolean(usage),
    ...(usage && usage.type === "response.done" ? { note: JSON.stringify(usage.usage) } : { note: "context-size compaction has nothing to trigger on" }),
  });
} catch (error) {
  checks.push({ name: "session", ok: false, note: error instanceof Error ? error.message : String(error) });
} finally {
  clearInterval(silence);
  await adapter.close().catch(() => {});
}

console.log("\nProvider events seen:");
for (const [type, count] of [...wire].sort()) console.log(`  ${String(count).padStart(5)}  ${type}`);
console.log(`\nAudio received: ${(samples / 24_000).toFixed(1)}s`);
console.log("\nChecklist:");
for (const check of checks) {
  const mark = check.ok === "skipped" ? "SKIP" : check.ok ? "PASS" : "FAIL";
  console.log(`  ${mark}  ${check.name}${check.note ? `\n        ${check.note}` : ""}`);
}
const failed = checks.filter((check) => check.ok === false).length;
console.log(failed ? `\n${failed} failed.` : "\nAll checks passed.");
process.exit(failed ? 1 : 0);
