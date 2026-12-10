import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { ScriptedModel, startRig, tempDir, tempProject } from "./acp-helpers.js";

const PACKAGE = join(dirname(fileURLToPath(import.meta.url)), "..");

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

async function readShot(vision: boolean | undefined): Promise<string> {
  const root = tempProject({ "notes.txt": "one\n" });
  writeFileSync(join(root, "shot.png"), png(12, 12));
  let result = "";
  const model = new ScriptedModel({ root: [{ call: "read", input: { path: "shot.png" } }, (view) => { result = view.lastResult; return { say: "Seen." }; }] });
  const rig = startRig({ model, home: tempDir("lether-acp-home-"), ...(vision !== undefined ? { vision } : {}) });
  try {
    await rig.initialize();
    const session = await rig.newSession(root);
    assert.equal((await rig.prompt(session.sessionId, "What is in shot.png?")).stopReason, "end_turn");
  } finally {
    await rig.close();
  }
  return result;
}

test("vision reaches Lether: read shows the image with it, and describes it only without it (the default)", async () => {
  assert.match(await readShot(true), /shot\.png: PNG image, 12x12 px.*Shown to you as img1/);
  assert.match(await readShot(undefined), /shot\.png: PNG image, 12x12 px.*cannot be shown images/);
  assert.match(await readShot(false), /cannot be shown images/);
});

test("lether-acp refuses --vision with --no-vision", () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const out = spawnSync(process.execPath, ["--import", "tsx", join(PACKAGE, "src", "main.ts"), "--vision", "--no-vision"], { cwd: PACKAGE, env, encoding: "utf8", timeout: 60_000, input: "" });
  assert.equal(out.status, 2, out.stderr);
  assert.match(out.stderr, /Give --vision or --no-vision, not both\./);
});
