import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync } from "node:fs";
import { codeExtension } from "../src/code/extension.js";
import { codeService } from "../src/code/service.js";
import { codeTool } from "../src/code/tool.js";
import { Session } from "../src/session.js";
import { FakeSemantic, TS_WORKSPACE } from "./code-helpers.js";
import { tempProject, tempState } from "./helpers.js";

test("the code service gets the extension's semantic provider even when something else asked for it first", async () => {
  const session = new Session({ root: tempProject(TS_WORKSPACE), stateDir: tempState() });
  const semantic = new FakeSemantic({ supports: (path) => path.endsWith(".ts"), hover: "function createRefund(): void" });
  const extension = codeExtension({ semantic, card: false, warm: false, impact: false });
  // A REPL group, a brief or a tool asks for the service before the extension's setup runs.
  const early = codeService(session);
  const tool = codeTool(session, session.root, early);
  await extension.setup!(session);
  try {
    assert.equal(codeService(session), early, "one service per session");
    assert.equal(codeService(session).semantic, semantic, "the provider is not lost to whoever asked first");
    const hover = await tool.run({ op: "hover", path: "packages/api/src/routes.ts", line: 4, column: 10 });
    assert.match(hover.text, /from the language server/, "a tool made before setup uses the provider too");
    assert.throws(() => codeService(session, { semantic: new FakeSemantic({}) }), /different semantic provider/);
  } finally {
    await extension.dispose!(session);
  }
});

test("a state directory given after the service was made applies when the index has not opened yet", async () => {
  const session = new Session({ root: tempProject(TS_WORKSPACE), stateDir: tempState() });
  const elsewhere = tempState();
  const service = codeService(session);
  codeService(session, { stateDir: elsewhere });
  try {
    await service.index.warm();
    assert.ok(readdirSync(elsewhere).some((name) => name.startsWith("code-index-")), "the index lives where the later caller said");
    assert.throws(() => codeService(session, { stateDir: tempState() }), /already open/);
  } finally {
    await service.dispose();
  }
});
