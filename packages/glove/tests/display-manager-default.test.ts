import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Glove, DisplayManager, Displaymanager, type ModelAdapter } from "../src/index";

const model: ModelAdapter = {
  name: "test",
  setSystemPrompt() {},
  async prompt() {
    return { messages: [{ sender: "agent", text: "Done" }], tokens_in: 0, tokens_out: 0 };
  },
};

describe("display manager config", () => {
  it("gives a Glove built without a displayManager its own DisplayManager", async () => {
    const glove = new Glove({
      model,
      systemPrompt: "Help",
      compaction_config: { compaction_instructions: "Summarize" },
    }).build();

    assert.ok(glove.displayManager instanceof DisplayManager);
    await glove.processRequest("Hello");
  });

  it("uses the displayManager it is given", () => {
    const displayManager = new DisplayManager();
    const glove = new Glove({
      model,
      displayManager,
      systemPrompt: "Help",
      compaction_config: { compaction_instructions: "Summarize" },
    }).build();

    assert.equal(glove.displayManager, displayManager);
  });

  it("keeps the deprecated Displaymanager name working", () => {
    assert.equal(Displaymanager, DisplayManager);
    assert.ok(new Displaymanager() instanceof DisplayManager);
  });
});
