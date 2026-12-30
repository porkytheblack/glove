import { setTimeout as delay } from "node:timers/promises";
import type {
  Message,
  ModelAdapter,
  ModelPromptResult,
  NotifySubscribersFunction,
  PromptRequest,
} from "glove-core";

export class FoundryEchoModel implements ModelAdapter {
  readonly name = "foundry-echo";

  setSystemPrompt(_prompt: string): void {}

  async prompt(
    request: PromptRequest,
    notify: NotifySubscribersFunction,
    signal?: AbortSignal,
  ): Promise<ModelPromptResult> {
    const last = [...request.messages]
      .reverse()
      .find((message) => message.sender === "user");
    // A run that is still going when a test does something about it.
    if (last?.text.startsWith("slow:")) await delay(5_000, undefined, { signal });
    const text = `[foundry-echo] ${last?.text ?? ""}`;
    await notify("text_delta", { text });
    await notify("model_response_complete", {
      text,
      stop_reason: "end_turn",
      tokens_in: 2,
      tokens_out: 3,
    });
    const message: Message = { sender: "agent", text };
    return { messages: [message], tokens_in: 2, tokens_out: 3 };
  }
}
