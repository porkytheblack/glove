import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { z } from "zod";
import { createLether, type LetherExtension } from "../src/index.js";
import { workbenchExtension } from "../src/workbench/index.js";
import { ScriptedModel, tempProject, tempState } from "./helpers.js";
import { groupMembers, sleep, until } from "./wb-helpers.js";

/** A tool that only waits, so an outside change can land while no command of Lether's runs. */
const waiting: LetherExtension = {
  name: "wait",
  tools: () => [{
    name: "wait", description: "Wait a moment.", inputSchema: z.object({}), kind: "internal",
    run: async () => { await sleep(1500); return { ok: true, text: "waited" }; },
  }],
};

test("end to end: background commands in the context block, an outside edit joins the running turn, dispose stops everything", async () => {
  const root = tempProject({ "a.txt": "a\n" });
  const model = new ScriptedModel({
    root: [
      { call: "shell", input: { command: "export WB_STAGE=one; sleep 300", background: true } },
      (view) => {
        assert.match(view.lastResult, /Started in the background as bg_1/);
        return { call: "shell", input: { command: "echo \"[${WB_STAGE-}]\"; export WB_STAGE=two" } };
      },
      (view) => {
        assert.match(view.lastResult, /\[\]/, "a background command's exports do not reach the session");
        assert.match(view.transcript, /<background>\nbg_1 running \d+ s: export WB_STAGE=one; sleep 300\n<\/background>/);
        // Changes just after a command of Lether's count as its own; let that span pass.
        return { call: "wait", input: {} };
      },
      () => {
        // An editor saves a file while the agent is between commands.
        writeFileSync(join(root, "a.txt"), "edited elsewhere\n");
        return { call: "wait", input: {} };
      },
      (view) => {
        assert.match(view.transcript, /Files changed outside Lether: a\.txt\. Read a file again before editing it/);
        return { call: "shell", input: { command: "echo $WB_STAGE" } };
      },
      (view) => {
        assert.match(view.lastResult, /two/);
        return { say: "done" };
      },
    ],
  });
  const agent = createLether({
    root, stateDir: tempState(), model, mode: "auto", gate: { maxRounds: 0 },
    extensions: [workbenchExtension({ debounceMs: 100 }), waiting],
  });
  await agent.ready();
  await agent.session.workbench.watching();
  await sleep(300);
  let result;
  try {
    result = await agent.run("Start the server and carry on.");
  } catch (cause) {
    await agent.dispose();
    throw cause;
  }
  assert.equal(result.text, "done");
  assert.equal(model.seenBy("root").length, 6);

  const job = agent.session.workbench.backgroundJobs()[0]!;
  assert.equal(job.status, "running");
  assert.ok((groupMembers(job.pid!) ?? [1]).length > 0);
  await agent.dispose();
  assert.equal(agent.session.workbench.backgroundJobs()[0]!.status, "killed");
  assert.ok(await until(() => (groupMembers(job.pid!) ?? []).length === 0), "nothing Lether started is left running");
});

test("end to end: a long foreground command is moved to the background, and its handle reads it", async () => {
  const root = tempProject({ "a.txt": "a\n" });
  const model = new ScriptedModel({
    root: [
      { call: "shell", input: { command: "echo begin; sleep 2; echo end", timeoutMs: 1000 } },
      (view) => {
        assert.match(view.lastResult, /begin/);
        assert.match(view.lastResult, /moved to the background as bg_1/);
        return { call: "wait", input: {} };
      },
      { call: "wait", input: {} },
      { call: "shell", input: { handle: "bg_1" } },
      (view) => {
        assert.match(view.lastResult, /end/);
        assert.match(view.lastResult, /bg_1: exited 0/);
        return { say: "finished" };
      },
    ],
  });
  const agent = createLether({ root, stateDir: tempState(), model, mode: "auto", gate: { maxRounds: 0 }, extensions: [workbenchExtension({ watch: false }), waiting] });
  try {
    assert.equal((await agent.run("Run it.")).text, "finished");
  } finally {
    await agent.dispose();
  }
});
