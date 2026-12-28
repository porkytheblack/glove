import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { z } from "zod";
import { composeAgent } from "../../../../src/composition.js";
import { defineAgent } from "../../../../src/index.js";
import { FileStore } from "../../file-store.js";
import { ShopModel } from "../../shop-model.js";
import { paymentsApp } from "../../shop.js";

const directory = () => process.env.FOUNDRY_TEST_SHOP_DIR!;

export default defineAgent({
  description: "Keeps a small shop",
  components: composeAgent(paymentsApp),
  store: ({ conversationId }) => new FileStore(join(directory(), "transcripts"), conversationId),
  terminals: true,
  caches: true,
  mesh: true,
  tools: (_agent, ctx) => [{
    name: "place_order",
    description: "Order something",
    inputSchema: z.object({ item: z.string(), count: z.number() }),
    requiresPermission: true,
    async do({ item, count }: { readonly item: string; readonly count: number }, _display: unknown, _glove: unknown, _signal: unknown, _selection: unknown, call?: { readonly uid: string; readonly actor?: { readonly authority?: unknown } }) {
      appendFileSync(join(directory(), "orders.jsonl"), `${JSON.stringify({ item, count, uid: call?.uid, authority: call?.actor?.authority })}\n`);
      return { status: "success" as const, data: `${count} ${item} ordered` };
    },
  }, {
    name: "count_stock",
    description: "Count what is on the shelves. Takes until the file `counted` is there.",
    inputSchema: z.object({}),
    async do() {
      writeFileSync(join(directory(), "counting"), String(process.pid));
      while (!existsSync(join(directory(), "counted"))) await new Promise((resolveWait) => setTimeout(resolveWait, 10));
      return { status: "success" as const, data: "14 tins" };
    },
  }, {
    name: "rename_shop",
    description: "Give the shop another name",
    inputSchema: z.object({ name: z.string() }),
    async do({ name }: { readonly name: string }) {
      await Effect.runPromise(ctx.data.putAgent({ ...ctx.agentInstance, name }));
      return { status: "success" as const, data: name };
    },
  }],
  model: () => new ShopModel(),
  systemPrompt: "Fixture shopkeeper",
});
