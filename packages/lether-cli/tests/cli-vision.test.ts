import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { MAIN_HELP, commandHelp } from "../src/cli/help.js";
import { ScriptedModel, plainProject, run, tempHome } from "./cli-helpers.js";

/** A small solid PNG, built with zlib alone. */
function png(width: number, height: number): Buffer {
  const raw = Buffer.alloc((width * 4 + 1) * height, 0x80);
  for (let y = 0; y < height; y++) raw[y * (width * 4 + 1)] = 0;
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

const LOOK = ["-p", "What is in shot.png?", "--no-semantic", "--no-watch", "--no-persist", "--quiet"];

function looker(): ScriptedModel {
  return new ScriptedModel({ root: [{ call: "read", input: { path: "shot.png" } }, { say: "A grey square." }] });
}

/** Run a look with these flags and settings: the images the model was sent after the read, and what read said. */
async function look(flags: string[], settings?: Record<string, unknown>): Promise<{ images: number; result: string }> {
  const cwd = plainProject();
  writeFileSync(join(cwd, "shot.png"), png(16, 16));
  const home = tempHome();
  if (settings) {
    mkdirSync(join(home, ".lether"), { recursive: true });
    writeFileSync(join(home, ".lether", "settings.json"), JSON.stringify(settings));
  }
  const model = looker();
  const out = await run([...LOOK, ...flags], { cwd, home, model });
  assert.equal(out.code, 0, out.stderr);
  return { images: model.requests[1]!.images, result: model.requests[1]!.lastResult };
}

test("--vision sends the image to the model; without it (the default) read only describes it", async () => {
  const on = await look(["--vision"]);
  assert.equal(on.images, 1);
  assert.match(on.result, /shot\.png: PNG image, 16x16 px.*Shown to you as img1/);
  const off = await look([]);
  assert.equal(off.images, 0);
  assert.match(off.result, /cannot be shown images/);
});

test("vision in settings turns it on; --no-vision overrides the settings", async () => {
  assert.equal((await look([], { vision: true })).images, 1);
  assert.equal((await look(["--no-vision"], { vision: true })).images, 0);
});

test("--vision and --no-vision together are a usage error, for runs and for acp", async () => {
  const cwd = plainProject();
  const home = tempHome();
  const both = await run([...LOOK, "--vision", "--no-vision"], { cwd, home, model: looker() });
  assert.equal(both.code, 2, both.stderr);
  assert.match(both.stderr, /Give --vision or --no-vision, not both\./);
  const acp = await run(["acp", "--vision", "--no-vision"], { cwd, home, model: looker() });
  assert.equal(acp.code, 2, acp.stderr);
  assert.match(acp.stderr, /Give --vision or --no-vision, not both\./);
});

test("help names the vision flags", () => {
  assert.match(MAIN_HELP, /--vision, --no-vision/);
  assert.match(commandHelp("acp"), /--vision, --no-vision/);
});
