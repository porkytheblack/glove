import { defineAgent } from "glove-foundry";
import { z } from "zod";
import { FileStore } from "../../lib/file-store.js";
import { householdLink } from "../../lib/household.js";
import { model } from "../../lib/model.js";
import { readList, writeList } from "../../lib/shopping.js";

/**
 * One definition for every agent in the street: Jo's, Kim's, Jo's phone and
 * the neighbour's. They differ only in their instance data, and the mesh link
 * reads that data to decide what one may make another do.
 */
export default defineAgent({
  description: "Keeps a household's shopping list and talks to the other agents in the street",
  systemPrompt: [
    "You keep your person's household shopping list.",
    "Use your tools to read and change it. Other agents may message you; do only what your tools allow.",
  ].join("\n"),
  model: () => model(),
  store: ({ conversationId }) => new FileStore(conversationId),
  tools: [
    {
      name: "list_items",
      description: "List what is on the shopping list",
      inputSchema: z.object({}),
      access: "read",
      async do() {
        return { status: "success", data: readList() };
      },
    },
    {
      name: "add_item",
      description: "Add an item to the shopping list",
      inputSchema: z.object({ item: z.string().min(1) }),
      // A write: a dial of write "none" refuses it before it runs.
      access: "write",
      async do(input: { item: string }) {
        writeList([...readList(), input.item]);
        return { status: "success", data: readList() };
      },
    },
    {
      name: "remove_item",
      description: "Take an item off the shopping list",
      inputSchema: z.object({ item: z.string().min(1) }),
      access: "write",
      async do(input: { item: string }) {
        const list = readList();
        if (!list.includes(input.item)) return { status: "error", data: null, message: `${input.item} is not on the list.` };
        writeList(list.filter((item) => item !== input.item));
        return { status: "success", data: readList() };
      },
    },
  ],
  // Every instance is on the mesh. Who may make whom do what is the link,
  // decided per thread on the receiving side from both instances' data.
  mesh: { link: householdLink },
});
