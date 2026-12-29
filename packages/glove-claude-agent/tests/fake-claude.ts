import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** One model reply: text, a call to one of Glove's tools, both, a refusal, or silence until the client leaves. */
export type Step = { text?: string; call?: [name: string, input: unknown]; hang?: true; refuse?: true };

/** The Messages API with scripted replies. The Claude Code binary is the real one. */
export async function fakeClaude() {
  const home = mkdtempSync(join(tmpdir(), "glove-claude-agent-"));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const requests: any[] = [];
  let script: Step[] = [];
  let ids = 0;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      if (!/\/v1\/messages(\?|$)/.test(req.url ?? "")) return void res.writeHead(200, { "content-type": "application/json" }).end("{}");
      const request = JSON.parse(body);
      requests.push(request);
      const step = script.shift() ?? { text: "(script ran out)" };
      if (step.hang) return;
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      send("message_start", { message: { id: `msg_${++ids}`, type: "message", role: "assistant", model: request.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 1 } } });
      let index = 0;
      if (step.text !== undefined) {
        send("content_block_start", { index, content_block: { type: "text", text: "" } });
        send("content_block_delta", { index, delta: { type: "text_delta", text: step.text } });
        send("content_block_stop", { index: index++ });
      }
      if (step.call) {
        send("content_block_start", { index, content_block: { type: "tool_use", id: `toolu_${++ids}`, name: `mcp__glove__${step.call[0]}`, input: {} } });
        send("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(step.call[1]) } });
        send("content_block_stop", { index });
      }
      send("message_delta", { delta: { stop_reason: step.refuse ? "refusal" : step.call ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
      send("message_stop", {});
      res.end();
    });
  });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  return {
    home,
    requests,
    /** Set the next replies and forget the requests so far. */
    play(...steps: Step[]) { script = steps; requests.length = 0; },
    /** Everything the model was sent in its latest request. */
    seen: (): string => JSON.stringify(requests.at(-1)?.messages),
    env: {
      PATH: process.env.PATH,
      HOME: home,
      CLAUDE_CONFIG_DIR: home,
      ANTHROPIC_API_KEY: "test-key",
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      NO_PROXY: "127.0.0.1",
    },
    close() {
      server.closeAllConnections();
      server.close();
      rmSync(home, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
