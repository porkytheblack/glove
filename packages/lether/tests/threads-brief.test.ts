import assert from "node:assert/strict";
import test from "node:test";
import { codeExtension } from "../src/code/extension.js";
import { createLether, type LetherExtension } from "../src/index.js";
import type { BriefContribution } from "../src/threads/index.js";
import { FakeSemantic, TS_WORKSPACE } from "./code-helpers.js";
import { ScriptedModel, tempProject, tempState } from "./helpers.js";

test("threads: a new child's brief carries a repo map of the area its goal names; extensions that fail or add nothing leave the goal as it was", async () => {
  const asked: string[] = [];
  const failing: LetherExtension & BriefContribution = {
    name: "flaky",
    brief() { throw new Error("no brief today"); },
  };
  const counting: LetherExtension & BriefContribution = {
    name: "counting",
    brief(_session, parent, child, request) {
      asked.push(`${parent.id}->${child.id} ${request.agent}`);
      return undefined;
    },
  };
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [
        { agent: "explore", goal: "Find where refunds are validated in packages/api/src/refunds." },
        { agent: "explore", goal: "Say what this project is." },
      ] } },
      { call: "agent", input: { runs: [{ thread: "th_2", goal: "And in packages/api/src?" }] } },
      { say: "Explored." },
    ],
    th_2: [
      (view) => {
        assert.match(view.transcript, /Find where refunds are validated in packages\/api\/src\/refunds\.\n\n<brief-context from=\\?"code\\?">\n<repo-map dir=\\?"packages\/api\/src\/refunds\\?"/);
        assert.doesNotMatch(view.transcript, /brief-context from=\\?"(flaky|counting)/);
        return { say: "In service.ts." };
      },
      (view) => {
        // A continued thread already has its map: the new goal arrives as written.
        assert.equal((view.transcript.match(/<brief-context/g) ?? []).length, 1);
        return { say: "Same place." };
      },
    ],
    th_3: [
      (view) => {
        assert.doesNotMatch(view.transcript, /<brief-context/, "a goal naming no directory gets no map");
        return { say: "A payments workspace." };
      },
    ],
  });
  const agent = createLether({
    root: tempProject(TS_WORKSPACE), stateDir: tempState(), model, mode: "accept-edits",
    extensions: [failing, codeExtension({ semantic: new FakeSemantic({ supports: () => false }) }), counting],
  });
  try {
    const result = await agent.run("Look around.");
    assert.equal(result.text, "Explored.");
    // Children are briefed concurrently; once each, and not again when continued.
    assert.deepEqual(asked.sort(), ["th_1->th_2 explore", "th_1->th_3 explore"]);
  } finally {
    await agent.dispose();
  }
});
