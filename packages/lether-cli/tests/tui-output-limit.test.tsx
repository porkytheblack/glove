import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openSurface } from "lether";
import { ScriptedModel, frameHas, renderApp, tempProject } from "./tui-helpers.js";

test("a turn whose reply was cut off at the output limit ends with a notice saying so", async () => {
  // Two output tokens a reply and no stop reason: at an output limit of 2, every reply is cut off.
  const model = new ScriptedModel({ root: [{ say: "1 + 2 +" }, { say: "1 + 2 + 3 +" }, { say: "1 + 2 + 3 + 4 +" }] });
  const surface = await openSurface({
    root: tempProject({ "a.txt": "one\n" }), home: mkdtempSync(join(tmpdir(), "lether-tui-home-")), model,
    persist: false, watch: false, semantic: false, trust: "trusted", outputLimit: 2,
  });
  const app = await renderApp(surface);
  try {
    await app.type("What is 1+2+3+4?");
    await app.enter();
    const frame = await frameHas(app, "Reply cut off");
    assert.match(frame.replace(/\s+/g, " "), /cut off at its output limit \(2 output tokens, at the limit of 2\)/);
    assert.match(frame.replace(/\s+/g, " "), /--max-output-tokens/);
    assert.equal(model.requests.length, 3, "the first reply and two retries");
  } finally {
    app.unmount();
    await surface.close();
  }
});
