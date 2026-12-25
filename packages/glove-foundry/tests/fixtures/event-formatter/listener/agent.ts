import { writeFile } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import { defaultEventFormatter, type Message } from "glove-core";
import { z } from "zod";
import { defineAgent } from "../../../../src/index.js";

/** The source only this app's own client sends: the person's words. */
const PERSON = "app:person";

/** What the model was shown: each message that isn't a tool result, as `who:text`. */
function shown(messages: ReadonlyArray<Message>): string {
  return messages
    .filter((message) => message.sender === "user" && !message.tool_results?.length)
    .map((message) => `${message.framework_context ?? "person"}:${message.text}`)
    .join("|");
}

export default defineAgent({
  description: "Reads a person's messages sent while it works",
  maxConcurrentRuns: 1,
  systemPrompt: "Work, and read what arrives.",
  eventFormatter: (events, phase) => {
    if (events.some((event) => event.source !== PERSON)) return defaultEventFormatter(events, phase);
    return { sender: "user", text: events.map((event) => (typeof event.content === "string" ? event.content : "")).join("\n\n") };
  },
  tools: [{
    name: "pause",
    description: "Take a moment.",
    inputSchema: z.object({}),
    async do() {
      await writeFile(process.env.FOUNDRY_TEST_FORMATTER_MARKER!, "started");
      await setTimeout(1_500);
      return { status: "success" as const, data: "paused" };
    },
  }],
  model: () => ({
    name: "formatter-fixture",
    setSystemPrompt() {},
    async prompt(request) {
      const working = request.messages[0]?.text === "work" && !request.messages.some((message) => message.tool_results?.length);
      const reply: Message = working
        ? { sender: "agent", text: "", tool_calls: [{ id: "pause-1", tool_name: "pause", input_args: {} }] }
        : { sender: "agent", text: shown(request.messages) };
      return { messages: [reply], tokens_in: 1, tokens_out: 1 };
    },
  }),
});
