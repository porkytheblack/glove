import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/** A model behind an address, for factories that bring no code. It says what it was given, and by whose key. `call name {…}` makes it call that tool. */
export async function mirrorServer(): Promise<{ readonly url: string; readonly close: () => void }> {
  const server: Server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += String(chunk);
    const { messages, tools } = JSON.parse(text) as { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] };
    const said = (content: unknown) => typeof content === "string" ? content : (content as { text?: string }[] | null)?.map((part) => part.text ?? "").join("") ?? "";
    const last = messages.at(-1)!;
    const call = last.role === "user" ? /^call (\w+) (.*)$/s.exec(said(last.content)) : null;
    const message = call
      ? { role: "assistant", content: null, tool_calls: [{ id: `call_${Date.now()}`, type: "function", function: { name: call[1], arguments: call[2] } }] }
      : { role: "assistant", content: JSON.stringify({ system: messages.filter(({ role }) => role === "system").map(({ content }) => said(content)).join("\n"), last: said(last.content), key: request.headers.authorization ?? request.headers["api-key"], tools: tools?.map((tool) => tool.function.name) }) };
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ id: "x", object: "chat.completion", created: 0, model: "mirror", choices: [{ index: 0, message, finish_reason: call ? "tool_calls" : "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, close: () => { server.closeAllConnections(); server.close(); } };
}
