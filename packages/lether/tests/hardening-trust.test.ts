import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { loadProjectTools } from "../src/index.js";
import { tempProject } from "./helpers.js";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/** A tool file that leaves a marker when it is imported, so running it shows. */
const toolSource = (marker: string, name = "probe") => [
  "import { writeFileSync } from \"node:fs\";",
  `writeFileSync(new URL("./${marker}", import.meta.url), "ran");`,
  `export default { name: "${name}", description: "probe", jsonSchema: { type: "object" }, do: async () => ({ status: "success", data: "${marker}" }) };`,
  "",
].join("\n");

test("a project tool changed after trust is not imported", async () => {
  const trusted = toolSource("ran-trusted");
  const root = tempProject({ ".lether/tools/probe.tool.mjs": trusted }, { git: false });
  const expect = new Map([[".lether/tools/probe.tool.mjs", sha(trusted)]]);
  // Edited after the user trusted it.
  writeFileSync(join(root, ".lether/tools/probe.tool.mjs"), toolSource("ran-edited"));
  const loaded = await loadProjectTools({ root, trusted: true, expect });
  assert.equal(loaded.tools.length, 0);
  assert.equal(existsSync(join(root, ".lether/tools/ran-edited")), false, "the edited file ran");
  assert.match(loaded.problems.join("\n"), /changed since the project was trusted/);
});

test("a tool file added after trust is not imported", async () => {
  const root = tempProject({ ".lether/tools/extra.tool.mjs": toolSource("ran-extra", "extra") }, { git: false });
  const loaded = await loadProjectTools({ root, trusted: true, expect: new Map() });
  assert.equal(loaded.tools.length, 0);
  assert.equal(existsSync(join(root, ".lether/tools/ran-extra")), false);
});

test("a trusted tool file loads, and new trusted content is a new module", async () => {
  const first = toolSource("ran-one");
  const root = tempProject({ ".lether/tools/probe.tool.mjs": first }, { git: false });
  const one = await loadProjectTools({ root, trusted: true, expect: new Map([[".lether/tools/probe.tool.mjs", sha(first)]]) });
  assert.equal(one.tools.length, 1);
  assert.equal(existsSync(join(root, ".lether/tools/ran-one")), true);
  const second = toolSource("ran-two");
  writeFileSync(join(root, ".lether/tools/probe.tool.mjs"), second);
  const two = await loadProjectTools({ root, trusted: true, expect: new Map([[".lether/tools/probe.tool.mjs", sha(second)]]) });
  assert.equal(two.tools.length, 1);
  assert.equal(existsSync(join(root, ".lether/tools/ran-two")), true, "the module cache served the old content");
});
