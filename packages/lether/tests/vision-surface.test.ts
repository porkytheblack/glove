import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadSettings, openSurface } from "../src/index.js";
import { ScriptedModel, tempProject } from "./helpers.js";

function home(settings?: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), "lether-test-home-"));
  if (settings) {
    mkdirSync(join(dir, ".lether"), { recursive: true });
    writeFileSync(join(dir, ".lether", "settings.json"), JSON.stringify(settings));
  }
  return dir;
}

test("settings: vision is read, and a value that is not a boolean is an error", () => {
  const root = tempProject({}, { git: false });
  assert.equal(loadSettings({ root, home: home({ vision: true }) }).settings.vision, true);
  assert.equal(loadSettings({ root, home: home() }).settings.vision, undefined);
  assert.equal(loadSettings({ root, home: home({ vision: true }), flags: { vision: false } }).settings.vision, false);
  const bad = loadSettings({ root, home: home({ vision: "yes" }) });
  assert.ok(bad.errors.some((error) => /vision must be true or false/.test(error)), bad.errors.join("; "));
});

test("assemble: the vision option reaches Lether, the settings key applies when no option is given, and the option wins", async () => {
  const cases: Array<{ settings?: Record<string, unknown>; option?: boolean; expected: boolean }> = [
    { expected: false },
    { option: true, expected: true },
    { settings: { vision: true }, expected: true },
    { settings: { vision: true }, option: false, expected: false },
  ];
  for (const { settings, option, expected } of cases) {
    const surface = await openSurface({
      root: tempProject({ "a.txt": "a\n" }), home: home(settings), model: new ScriptedModel({ root: [] }),
      persist: false, watch: false, semantic: false, trust: "trusted", ...(option !== undefined ? { vision: option } : {}),
    });
    try {
      assert.equal(surface.lether.session.visionFor(surface.lether.root), expected, JSON.stringify({ settings, option }));
    } finally {
      await surface.close();
    }
  }
});
