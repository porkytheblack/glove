import { appendFileSync } from "node:fs";
import { z } from "zod";
import { defineAgent } from "../../../../src/index.js";
import { ScriptedModel } from "../../delegation-scripted.js";
import { FileStore } from "../../file-store.js";

const note = { to: "lena", note: "8 works" };

export default defineAgent({
  description: "Sends a note once someone approves it",
  store: ({ conversationId }) => new FileStore(process.env.FOUNDRY_TEST_APPROVAL_DIR!, conversationId),
  tools: [{
    name: "send_note",
    description: "Send a note",
    inputSchema: z.object({ to: z.string(), note: z.string() }),
    requiresPermission: true,
    async do(input: { readonly to: string; readonly note: string }, _display: unknown, _glove: unknown, _signal: unknown, _selection: unknown, call?: { readonly uid: string }) {
      appendFileSync(process.env.FOUNDRY_TEST_APPROVAL_LOG!, `${JSON.stringify({ ...input, callUid: call?.uid })}\n`);
      return { status: "success" as const, data: "delivered" };
    },
  }],
  // "send" asks to send the note. A decision that reaches a conversation that
  // moved on reads as an event: approved, it sends again; denied, it lets go.
  model: () => new ScriptedModel(
    (last) => last.includes("denied your earlier request") ? { say: "understood: not sending" }
      : last === "send both" ? { calls: [{ call: "send_note", input: note }, { call: "send_note", input: { ...note, to: "omar" } }] }
      : last.includes("approved your earlier request") || last.includes("send") ? { call: "send_note", input: note }
      : { say: `ok: ${last}` },
    (result) => `sent: ${(JSON.parse(result) as { status: string }).status}`,
  ),
  systemPrompt: "Fixture approver",
});
