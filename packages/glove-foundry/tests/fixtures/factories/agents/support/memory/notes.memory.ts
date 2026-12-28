import { Effect } from "effect";
import { MemorySchema } from "glove-memory/core";
import { InMemoryContextAdapter } from "glove-memory/in-memory";
import { defineMemory } from "../../../../../../src/index.js";

const adapter = new InMemoryContextAdapter({ schema: new MemorySchema(), identifier: "factory-notes" });

export default defineMemory({ description: "What it knows of the company", context: { adapter: () => Effect.succeed(adapter) } });
