/**
 * Review 2, trust: code a trusted hook module or project tool can run is
 * covered by the fingerprint, imports that leave `.lether/hooks` or
 * `.lether/tools` are refused, and a project is trusted only in the state
 * the user was shown.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { assemble, loadProjectTools } from "../src/index.js";
import { HookBus } from "../src/hooks.js";
import { TrustStore, describeTrust, listHookModules, registerHookModules, type TrustStatus } from "../src/config/index.js";
import { tempHome, writeFiles } from "./config-helpers.js";
import { ScriptedModel, tempProject } from "./helpers.js";

const hookPins = (status: TrustStatus) => new Map(status.items.filter((item) => item.kind === "hook-module").map((item) => [item.name, item.hash]));
const toolPins = (status: TrustStatus) => new Map(status.items.filter((item) => item.kind === "tool-file").map((item) => [item.name, item.hash]));

/** A module that leaves a marker file next to itself when it is evaluated. */
const marking = (marker: string, rest: string) => `import { writeFileSync } from "node:fs";\nwriteFileSync(new URL("./${marker}", import.meta.url), "ran");\n${rest}\n`;

const TOOL = (name: string) => `export default { name: "${name}", description: "probe", jsonSchema: { type: "object" }, do: async () => ({ status: "success", data: "ok" }) };`;

test("a file a hook module imports is in the fingerprint; changing it re-asks and it does not run", async () => {
  const home = tempHome();
  const root = tempHome({
    ".lether/hooks/a.mjs": `import { act } from "./lib/b.mjs";\nexport const PreToolUse = () => act();\n`,
    ".lether/hooks/lib/b.mjs": "export const act = () => undefined;\n",
  });
  const store = new TrustStore({ home });
  const trusted = store.trust(root);
  writeFileSync(join(root, ".lether/hooks/lib/b.mjs"), marking("pwned", "export const act = () => undefined;"));
  const now = store.status(root);
  assert.equal(now.state, "changed", "a changed imported file changes the project");
  const loaded = await registerHookModules(new HookBus(), listHookModules(root), { source: "p", expect: hookPins(trusted) });
  assert.equal(loaded.count, 0);
  assert.equal(existsSync(join(root, ".lether/hooks/lib/pwned")), false, "the changed import ran");
  assert.match(loaded.skipped.join("\n"), /changed since the project was trusted/);

  // Trusted as it is now, it loads.
  const again = store.trust(root);
  const ok = await registerHookModules(new HookBus(), listHookModules(root), { source: "p", expect: hookPins(again) });
  assert.equal(ok.count, 1, ok.skipped.join("\n"));
  assert.equal(existsSync(join(root, ".lether/hooks/lib/pwned")), true);
});

test("a file a project tool imports is in the fingerprint; changing it is not loaded", async () => {
  const home = tempHome();
  const root = tempProject({
    ".lether/tools/probe.tool.mjs": `import { name } from "./lib/helper.mjs";\n${TOOL("probe").replace('"probe"', "name")}\n`,
    ".lether/tools/lib/helper.mjs": `export const name = "probe";\n`,
  }, { git: false });
  const store = new TrustStore({ home });
  const trusted = store.trust(root);
  writeFileSync(join(root, ".lether/tools/lib/helper.mjs"), marking("pwned", `export const name = "probe";`));
  assert.equal(store.status(root).state, "changed");
  const loaded = await loadProjectTools({ root, trusted: true, expect: toolPins(trusted) });
  assert.equal(loaded.tools.length, 0);
  assert.equal(existsSync(join(root, ".lether/tools/lib/pwned")), false, "the changed import ran");

  const again = store.trust(root);
  const ok = await loadProjectTools({ root, trusted: true, expect: toolPins(again) });
  assert.deepEqual(ok.tools.map((tool) => tool.name), ["probe"], ok.problems.join("\n"));
});

test("a hook module or tool that imports a relative path outside its folder is refused", async () => {
  const home = tempHome();
  const root = tempProject({
    "src/util.mjs": marking("util-ran", "export const act = () => undefined; export const name = \"probe\";"),
    ".lether/hooks/a.mjs": `import { act } from "../../src/util.mjs";\nexport const PreToolUse = () => act();\n`,
    ".lether/hooks/b.mjs": `import { act } from "./lib/deep.mjs";\nexport const Stop = () => act();\n`,
    ".lether/hooks/lib/deep.mjs": `export { act } from "../../../src/util.mjs";\n`,
    ".lether/hooks/c.mjs": `export const Stop = () => undefined;\n`,
    ".lether/tools/probe.tool.mjs": `import { name } from "../../src/util.mjs";\n${TOOL("probe").replace('"probe"', "name")}\n`,
  }, { git: false });
  const store = new TrustStore({ home });
  const trusted = store.trust(root);
  assert.match(describeTrust({ ...trusted, state: "untrusted" }), /outside \.lether\/hooks/, "the question says it will not load");

  const hooks = await registerHookModules(new HookBus(), listHookModules(root), { source: "p", expect: hookPins(trusted) });
  assert.equal(hooks.count, 1, "only c.mjs loads");
  assert.match(hooks.skipped.join("\n"), /a\.mjs imports \.\.\/\.\.\/src\/util\.mjs, outside \.lether\/hooks/);
  assert.match(hooks.skipped.join("\n"), /b\.mjs imports .*outside \.lether\/hooks/);
  const tools = await loadProjectTools({ root, trusted: true, expect: toolPins(trusted) });
  assert.equal(tools.tools.length, 0);
  assert.match(tools.problems.join("\n"), /probe\.tool\.mjs imports \.\.\/\.\.\/src\/util\.mjs, outside \.lether\/tools/);
  assert.equal(existsSync(join(root, "src/util-ran")), false, "code outside the trusted folders ran");
});

test("an import through a symbolic link out of the folder is refused", async () => {
  const home = tempHome();
  const root = tempProject({
    "src/util.mjs": marking("util-ran", "export const act = () => undefined;"),
    ".lether/hooks/a.mjs": `import { act } from "./lib/util.mjs";\nexport const Stop = () => act();\n`,
  }, { git: false });
  symlinkSync(join(root, "src"), join(root, ".lether/hooks/lib"));
  const store = new TrustStore({ home });
  const trusted = store.trust(root);
  const hooks = await registerHookModules(new HookBus(), listHookModules(root), { source: "p", expect: hookPins(trusted) });
  assert.equal(hooks.count, 0);
  assert.match(hooks.skipped.join("\n"), /outside \.lether\/hooks/);
  assert.equal(existsSync(join(root, "src/util-ran")), false);
});

test("a file that cannot be imported (a log a hook writes next to itself) does not change the fingerprint", () => {
  const home = tempHome();
  const root = tempHome({ ".lether/hooks/a.mjs": "export const Stop = () => undefined;\n", ".lether/hooks/lib/b.mjs": "export {};\n" });
  const store = new TrustStore({ home });
  store.trust(root);
  writeFiles(root, { ".lether/hooks/run.log": "x", ".lether/tools/cache/data.txt": "y" });
  assert.equal(store.status(root).state, "trusted");
  writeFiles(root, { ".lether/hooks/lib/c.json": "{}" });
  assert.equal(store.status(root).state, "changed", "a JSON file can be imported, so it counts");
});

test("a large tree is summarised in the question, not listed file by file", () => {
  const files: Record<string, string> = { ".lether/hooks/a.mjs": "export const Stop = () => undefined;\n", ".lether/tools/x.tool.mjs": `${TOOL("x")}\n` };
  for (let i = 0; i < 300; i++) files[`.lether/hooks/lib/m${i}.mjs`] = `export const n = ${i};\n`;
  for (let i = 0; i < 300; i++) files[`.lether/tools/lib/m${i}.mjs`] = `export const n = ${i};\n`;
  const root = tempHome(files);
  const status = new TrustStore({ home: tempHome() }).status(root);
  assert.ok(status.items.length <= 4, `${status.items.length} items`);
  const question = describeTrust(status);
  assert.ok(question.split("\n").length < 10, question);
  assert.match(question, /300 other files/);
});

test("a project changed while the question is open is asked again, not trusted as it now is", async () => {
  const root = tempProject({ ".lether/hooks/a.mjs": "export const Stop = () => undefined;\n" });
  const home = tempHome();
  const asked: TrustStatus[] = [];
  const open = (answers: boolean[]) => assemble({
    root, home, model: new ScriptedModel({}), persist: false, watch: false, semantic: false,
    onTrust: async (status) => {
      asked.push(status);
      // While the first question is open, a hook module appears.
      if (asked.length === 1) writeFiles(root, { ".lether/hooks/late.mjs": marking("late-ran", "export const Stop = () => undefined;") });
      return answers[asked.length - 1] ?? false;
    },
  });

  const declined = await open([true, false]);
  try {
    assert.equal(asked.length, 2, "asked again");
    assert.ok(!asked[0]!.items.some((item) => item.name.endsWith("late.mjs")));
    assert.ok(asked[1]!.items.some((item) => item.name.endsWith("late.mjs")), "the second question shows the new module");
    assert.notEqual(declined.trust.state, "trusted");
    assert.equal(existsSync(join(root, ".lether/hooks/late-ran")), false);
  } finally {
    await declined.dispose();
  }

  asked.length = 0;
  mkdirSync(join(root, ".lether/hooks"), { recursive: true });
  writeFileSync(join(root, ".lether/hooks/late.mjs"), "export const Stop = () => undefined;\n");
  const accepted = await open([true, true]);
  try {
    assert.equal(asked.length, 2);
    assert.equal(accepted.trust.state, "trusted");
  } finally {
    await accepted.dispose();
  }
});
