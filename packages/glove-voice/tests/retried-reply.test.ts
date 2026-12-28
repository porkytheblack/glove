import assert from "node:assert/strict";
import { test } from "node:test";
import EventEmitter from "eventemitter3";
import { Glove, MemoryStore, type ModelAdapter } from "glove-core";
import { GloveVoice } from "../src/voice";
import type { AudioIO, STTAdapter, TTSAdapter } from "../src/adapters/types";

console.debug = () => {};

/** Streams each text in turn, after thinking aloud. All but the last break off, as a dropped connection does. */
function breaking(...texts: string[]): ModelAdapter {
  return {
    name: "breaking",
    setSystemPrompt() {},
    async prompt(_request, notify) {
      const text = texts.shift()!;
      await notify("text_delta", { text: "The clock says five. ", reasoning: true });
      for (const word of text.split(/(?<= )/)) await notify("text_delta", { text: word });
      if (texts.length) throw new TypeError("fetch failed");
      await notify("model_response_complete", { text });
      return { messages: [{ sender: "agent", text }], tokens_in: 1, tokens_out: 1 };
    },
  };
}

test("a reply that broke off and came again starts its sentence over, and thinking isn't spoken", async () => {
  const spoken: string[] = [];
  const stt = Object.assign(new EventEmitter(), { isConnected: true, currentPartial: "", async connect() {}, sendAudio() {}, flushUtterance() {}, disconnect() {} });
  const createTTS = () => {
    const tts = Object.assign(new EventEmitter(), {
      isReady: true, async open() {}, destroy() {},
      sendText(text: string) { spoken.push(text.trim()); },
      flush() { queueMicrotask(() => tts.emit("done")); },
    });
    return tts as unknown as TTSAdapter;
  };
  const audio = {
    createCapture: () => Object.assign(new EventEmitter(), { async init() {}, async destroy() {} }),
    createPlayer: () => ({ async init() {}, enqueue() {}, onDrained(done: () => void) { done(); }, stop() {}, async destroy() {} }),
  } as unknown as AudioIO;
  const agent = new Glove({
    model: breaking("It is five. The sun", "It is five. The sun is out."),
    store: new MemoryStore("voice-retried"),
    systemPrompt: "You answer calls.",
    compaction_config: { compaction_instructions: "Summarize" },
    modelRetries: { retries: 1, delayMs: 0 },
  }).build();
  const voice = new GloveVoice(agent, { stt: stt as unknown as STTAdapter, createTTS, turnMode: "manual", audio });
  await voice.start();

  const response = new Promise<string>((resolve) => { voice.on("response", resolve); });
  stt.emit("final", "What time is it?");
  assert.equal(await response, "It is five. The sun is out.");
  assert.deepEqual(spoken, ["It is five.", "It is five.", "The sun is out."]);
  await voice.stop();
});
