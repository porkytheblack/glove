import { defineSubscriber } from "../../../../../../src/index.js";

export default defineSubscriber({
  description: "Notes each tool result",
  create: ({ emit }) => ({
    async record(type) { if (type === "tool_use_result") emit({ type: "factory.audit", data: {} }); },
  }),
});
