import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  Gateway, IMAGE_ALLOWANCE, IMAGES_ATTACHED, IMAGES_PER_CALL, IMAGE_KEEP_CALLS, IMAGE_MAX_EDGE, Session, canvasResizer, createLether, openSurface,
  readTool, sniffImage, type LetherOptions,
} from "../src/index.js";
import { ScriptedModel, tempProject, tempState, type Step } from "./helpers.js";
import { png } from "./vision-helpers.js";

/** A Lether on a project holding `images` (path to bytes) next to a text file. */
function lether(model: ScriptedModel, images: Record<string, Buffer>, options: Partial<LetherOptions> = {}) {
  const root = tempProject({ "README.md": "# demo\n" });
  for (const [path, bytes] of Object.entries(images)) writeFileSync(join(root, path), bytes);
  return { root, agent: createLether({ root, stateDir: tempState(), model, mode: "accept-edits", ...options }) };
}

const sizeOf = (base64: string) => sniffImage(Buffer.from(base64, "base64"));
const canvas = await canvasResizer();

test("sniffImage knows PNG, JPEG, GIF and WebP by their bytes, with dimensions", () => {
  assert.deepEqual(sniffImage(png(40, 30)), { format: "png", mediaType: "image/png", width: 40, height: 30 });
  // SOI, an APP0 segment, then SOF0 declaring 480 high and 640 wide.
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x03, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(sniffImage(jpeg), { format: "jpeg", mediaType: "image/jpeg", width: 640, height: 480 });
  const gif = Buffer.concat([Buffer.from("GIF89a", "ascii"), Buffer.from([0x20, 0x00, 0x10, 0x00]), Buffer.alloc(8)]);
  assert.deepEqual(sniffImage(gif), { format: "gif", mediaType: "image/gif", width: 32, height: 16 });
  const vp8x = Buffer.alloc(30);
  vp8x.write("RIFF", 0, "ascii"); vp8x.write("WEBP", 8, "ascii"); vp8x.write("VP8X", 12, "ascii");
  vp8x.writeUIntLE(1999, 24, 3); vp8x.writeUIntLE(999, 27, 3);
  assert.deepEqual(sniffImage(vp8x), { format: "webp", mediaType: "image/webp", width: 2000, height: 1000 });
  assert.equal(sniffImage(Buffer.from("just text\n")), undefined);
  assert.equal(sniffImage(Buffer.from([0x89, 0x50])), undefined);
});

test("vision on: the next model request carries the image as an image part, within bounds", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "shot.png" } },
      (view) => {
        assert.match(view.lastResult, /shot\.png: PNG image, 40x30 px, \d+ bytes\. Shown to you as img1 in <images>/);
        return { say: "It is a red rectangle." };
      },
    ],
  });
  const { agent } = lether(model, { "shot.png": png(40, 30) }, { vision: true });
  await agent.run("What is in shot.png?");
  const [first, second] = model.seenBy("root");
  assert.equal(first!.media.length, 0, "nothing attached before the read");
  assert.equal(second!.media.length, 1);
  assert.equal(second!.media[0]!.type, "image");
  assert.equal(second!.media[0]!.mediaType, "image/png");
  const sent = sizeOf(second!.media[0]!.data!);
  assert.deepEqual([sent?.width, sent?.height], [40, 30]);
  assert.match(second!.transcript, /img1: shot\.png \(40x30 px\)/);
  assert.match(readTool(agent.session, agent.root).description, /images are shown to you as images/);
  await agent.dispose();
});

test("vision off: no image part, the description and what to do instead; the tool says nothing of images", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "shot.png" } },
      (view) => {
        assert.match(view.lastResult, /PNG image, 40x30 px/);
        assert.match(view.lastResult, /cannot be shown images\. To check it, measure it with a script/);
        return { say: "Cannot see it." };
      },
    ],
  });
  const { agent } = lether(model, { "shot.png": png(40, 30) });
  await agent.run("What is in shot.png?");
  assert.ok(model.requests.every((request) => request.media.length === 0));
  assert.doesNotMatch(readTool(agent.session, agent.root).description, /image/i);
  await agent.dispose();
});

test("an image over the size bound is downscaled before it is sent", { skip: canvas ? false : "@napi-rs/canvas is not installed, so nothing can downscale" }, async () => {
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "wide.png" } },
      (view) => {
        assert.match(view.lastResult, /PNG image, 3200x1000 px/);
        assert.match(view.lastResult, /downscaled from 3200x1000 to 1568x490 px/);
        return { say: "Seen." };
      },
    ],
  });
  const { agent } = lether(model, { "wide.png": png(3200, 1000, (x) => [x % 256, 80, 160, 255]) }, { vision: true });
  await agent.run("Look at wide.png.");
  const media = model.seenBy("root")[1]!.media;
  assert.equal(media.length, 1);
  const sent = sizeOf(media[0]!.data!);
  assert.ok(sent && Math.max(sent.width!, sent.height!) <= IMAGE_MAX_EDGE, `sent ${sent?.width}x${sent?.height}`);
  assert.deepEqual([sent?.width, sent?.height], [1568, 490]);
  await agent.dispose();
});

test("an over-size image with nothing to downscale it is refused with the reason and what to do", async () => {
  const root = tempProject({}, { git: false });
  writeFileSync(join(root, "wide.png"), png(2000, 100));
  const session = new Session({ root, stateDir: tempState(), mode: "auto" });
  session.visionFor = () => true;
  session.imageResizer = async () => undefined;
  const result = await new Gateway(session, session.root).fold(readTool(session, session.root)).do({ path: "wide.png" }, undefined as never, undefined as never);
  assert.equal(result.status, "error");
  assert.match(String(result.data), /2000x100 px.*cannot be downscaled here.*Produce a smaller image/s);
  assert.equal(session.imageShelf(session.root.id).size, 0);
});

test("by bytes, not by name: a .png of text is text, a .txt holding a PNG is an image, other binary stays binary", async () => {
  const root = tempProject({ "notes.png": "first line\nsecond line\n" });
  writeFileSync(join(root, "pic.txt"), png(8, 8));
  writeFileSync(join(root, "blob.bin"), Buffer.from([1, 2, 0, 3, 4]));
  const session = new Session({ root, stateDir: tempState(), mode: "auto" });
  session.visionFor = () => true;
  const read = (path: string) => new Gateway(session, session.root).fold(readTool(session, session.root)).do({ path }, undefined as never, undefined as never);
  assert.match(String((await read("notes.png")).data), /^1\tfirst line\n2\tsecond line/);
  assert.match(String((await read("pic.txt")).data), /pic\.txt: PNG image, 8x8 px/);
  const blob = await read("blob.bin");
  assert.equal(blob.status, "error");
  assert.match(String(blob.message ?? blob.data), /blob\.bin is a binary file/);
});

test("count bounds: per call, attached at once, and an allowance that a change refills", async () => {
  const images: Record<string, Buffer> = {};
  for (let i = 1; i <= 14; i++) images[`s${i}.png`] = png(10 + i, 10);
  const names = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `s${from + i}.png`);
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { files: names(1, 6) } },
      (view) => {
        assert.match(view.lastResult, new RegExp(`s5\\.png: PNG image.*Not shown. One read call shows at most ${IMAGES_PER_CALL} images`));
        assert.match(view.lastResult, /s6\.png: PNG image.*Not shown/);
        return { call: "read", input: { files: names(5, 8) } };
      },
      { call: "read", input: { files: names(9, 10) } },
      (view) => {
        // Eight shown and nothing changed since: the ninth is refused, and the refusal says what lifts it.
        assert.match(view.lastResult, /s9\.png: PNG image.*Not shown\. You have been shown 8 images since anything last changed/);
        assert.match(view.lastResult, /after you change a file or run a command, images are shown again/);
        return { call: "shell", input: { command: "cp s1.png copy.png" } };
      },
      { call: "read", input: { files: names(9, 12) } },
      (view) => {
        assert.match(view.lastResult, /s9\.png: PNG image.*Shown to you as img9/);
        assert.match(view.lastResult, /s12\.png: PNG image.*Shown to you as img12/);
        return { say: "Compared them." };
      },
    ],
  });
  const { agent } = lether(model, images, { vision: true, imageAllowance: 8, rules: { allow: ["shell(cp *)"] } });
  await agent.run("Compare the screenshots.");
  const seen = model.seenBy("root");
  assert.equal(seen[1]!.media.length, IMAGES_PER_CALL);
  // After the second call: the four most recent (s5-s8) stay attached, s1-s4 are dropped.
  assert.equal(seen[2]!.media.length, IMAGES_ATTACHED);
  assert.deepEqual(seen[2]!.media.map((part) => part.name), names(5, 8));
  // The refused read attached nothing; the read after the command did.
  assert.deepEqual(seen[3]!.media.map((part) => part.name), names(5, 8));
  assert.deepEqual(seen[5]!.media.map((part) => part.name), names(9, 12));
  assert.ok(IMAGE_ALLOWANCE >= 14, "the default covers one look at a report of some length");
  await agent.dispose();
});

test("an unchanged image that is still shown is not sent again; a rebuilt one replaces it", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "page.png" } },
      { call: "read", input: { path: "page.png" } },
      (view) => {
        assert.match(view.lastResult, /page\.png: PNG image, 40x30 px.*Shown to you as img1 in <images> already, and the file has not changed since/);
        return { call: "shell", input: { command: "cp next.png page.png" } };
      },
      { call: "read", input: { path: "page.png" } },
      (view) => {
        assert.match(view.lastResult, /page\.png: PNG image, 50x20 px.*Shown to you as img2 in <images>/);
        return { say: "Looked at both versions." };
      },
    ],
  });
  // An allowance of one: the second read of the same bytes must not need a second.
  const { agent } = lether(model, { "page.png": png(40, 30), "next.png": png(50, 20) }, { vision: true, imageAllowance: 1, rules: { allow: ["shell(cp *)"] } });
  await agent.run("Check the page, rebuild it, check again.");
  const seen = model.seenBy("root");
  assert.equal(seen[1]!.media.length, 1);
  assert.equal(seen[2]!.media.length, 1, "the same image, once");
  // The rebuilt page is the only page.png shown: the stale one is gone.
  assert.equal(seen[4]!.media.length, 1);
  const shown = sizeOf(seen[4]!.media[0]!.data!);
  assert.deepEqual([shown?.width, shown?.height], [50, 20]);
  await agent.dispose();
});

test("reading a shown image again keeps it for a full stay", async () => {
  const filler: Step = { call: "read", input: { path: "README.md" } };
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "a.png" } },
      ...Array.from({ length: 5 }, () => filler),
      { call: "read", input: { path: "a.png" } },
      ...Array.from({ length: 7 }, () => filler),
      { say: "Done." },
    ],
  });
  const { agent } = lether(model, { "a.png": png(20, 20) }, { vision: true });
  await agent.run("Keep an eye on a.png.");
  const seen = model.seenBy("root");
  // Without the second read it would have gone after IMAGE_KEEP_CALLS calls.
  assert.ok(12 > IMAGE_KEEP_CALLS);
  assert.equal(seen[12]!.media.length, 1);
  assert.match(seen[7]!.lastResult, /Shown to you as img1 in <images> already/);
  await agent.dispose();
});

test("an image the model was told is still shown outlasts the ones added after it", async () => {
  const images: Record<string, Buffer> = {};
  for (const name of ["a", "b", "c", "d", "e"]) images[`${name}.png`] = png(10 + name.charCodeAt(0), 12);
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { files: ["a.png", "b.png", "c.png", "d.png"] } },
      { call: "read", input: { files: ["a.png", "e.png"] } },
      (view) => {
        assert.match(view.lastResult, /a\.png: PNG image.*Shown to you as img1 in <images> already/);
        return { say: "Compared." };
      },
    ],
  });
  const { agent } = lether(model, images, { vision: true });
  await agent.run("Compare a with the rest.");
  // e took the place of b, the oldest; a, just confirmed as shown, is still there.
  assert.deepEqual(model.seenBy("root")[2]!.media.map((part) => part.name).sort(), ["a.png", "c.png", "d.png", "e.png"]);
  await agent.dispose();
});

test("an attached image expires after its model calls, and a new turn starts with none", async () => {
  const steps: Step[] = [{ call: "read", input: { path: "a.png" } }];
  for (let i = 0; i < IMAGE_KEEP_CALLS; i++) steps.push({ call: "read", input: { path: "README.md" } });
  steps.push({ say: "Done." }, { say: "Second turn." });
  const model = new ScriptedModel({ root: steps });
  const { agent } = lether(model, { "a.png": png(12, 12) }, { vision: true });
  await agent.run("Look.");
  const seen = model.seenBy("root");
  for (let i = 1; i <= IMAGE_KEEP_CALLS; i++) assert.equal(seen[i]!.media.length, 1, `call ${i + 1} still shows it`);
  assert.equal(seen[IMAGE_KEEP_CALLS + 1]!.media.length, 0, "gone after its calls");
  await agent.run("And now?");
  assert.equal(seen.length + 1, model.seenBy("root").length);
  assert.equal(model.seenBy("root").at(-1)!.media.length, 0);
  await agent.dispose();
});

test("a child on a model not declared vision-capable is never sent an image; one on a declared model is", async () => {
  const image = { "shot.png": png(20, 20) };
  const child = (name: string): Step[] => [
    { call: "read", input: { path: "shot.png" } },
    (view) => ({ say: `${name}: ${view.lastResult.includes("cannot be shown images") ? "blind" : "seen"}` }),
  ];
  const main = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ agent: "explore", model: "small", name: "a", goal: "Describe shot.png." }] } },
      { call: "agent", input: { runs: [{ agent: "explore", model: "big", name: "b", goal: "Describe shot.png." }] } },
      { say: "Done." },
    ],
  });
  const small = new ScriptedModel({ th_2: child("small") });
  const big = new ScriptedModel({ th_3: child("big") });
  const { agent } = lether(main, image, { vision: true, models: { small, big }, visionModels: ["big"] });
  await agent.run("Have two children look at shot.png.");
  assert.ok(small.requests.every((request) => request.media.length === 0), "the small model was sent no image");
  assert.match(small.seenBy("th_2")[1]!.lastResult, /cannot be shown images/);
  assert.equal(big.seenBy("th_3")[1]!.media.length, 1);
  assert.match(main.requests[1]!.lastResult, /small: blind/);
  assert.match(main.requests[2]!.lastResult, /big: seen/);
  await agent.dispose();
});

test("a plan-mode thread on a plan model that takes no images is not sent one", async () => {
  const main = new ScriptedModel({ root: [{ call: "read", input: { path: "shot.png" } }, { say: "Planned." }] });
  const planner = new ScriptedModel({ root: [{ call: "read", input: { path: "shot.png" } }, { say: "Planned." }] });
  const { agent } = lether(main, { "shot.png": png(20, 20) }, { vision: true, mode: "plan", models: { planner }, roleModels: { plan: "planner" } });
  await agent.run("Plan from shot.png.");
  assert.equal(main.requests.length, 0, "plan mode ran on the plan model");
  assert.ok(planner.requests.every((request) => request.media.length === 0));
  assert.match(planner.requests[1]!.lastResult, /cannot be shown images/);
  await agent.dispose();
});

/** Every file under `dir`, as text. */
function filesUnder(dir: string): Array<{ path: string; text: string }> {
  const out: Array<{ path: string; text: string }> = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...filesUnder(path));
    else out.push({ path, text: readFileSync(path).toString("latin1") });
  }
  return out;
}

test("no image bytes in the event stream or the stored session", async () => {
  const root = tempProject({ "README.md": "# demo\n" });
  // Noise makes the encoding long and unique, so a fragment of it cannot match by chance.
  const bytes = png(64, 64, (x, y) => [(x * 37 + y * 11) % 256, (x * y) % 256, (x + y * 5) % 256, 255]);
  writeFileSync(join(root, "shot.png"), bytes);
  const base64 = bytes.toString("base64");
  const home = mkdtempSync(join(tmpdir(), "lether-test-home-"));
  const model = new ScriptedModel({ root: [{ call: "read", input: { path: "shot.png" } }, { say: "A noisy square." }] });
  const surface = await openSurface({ root, home, model, persist: true, watch: false, semantic: false, trust: "trusted", vision: true });
  try {
    await surface.lether.run("Look at shot.png.");
    assert.equal(model.requests[1]!.media.length, 1, "the image did reach the model");
    const events = JSON.stringify(surface.events.history());
    assert.match(events, /shot\.png: PNG image, 64x64 px/);
    for (const fragment of [base64.slice(0, 64), base64.slice(400, 464), "iVBORw0KGgo"]) assert.ok(!events.includes(fragment), "events hold no image data");
  } finally {
    await surface.close();
  }
  const stored = filesUnder(home);
  assert.ok(stored.length > 0, "the session was stored");
  assert.ok(stored.some((file) => file.text.includes("PNG image, 64x64 px")), "the stored session has the description");
  for (const file of stored) {
    for (const fragment of [base64.slice(0, 64), base64.slice(400, 464), "iVBORw0KGgo"]) assert.ok(!file.text.includes(fragment), `${file.path} holds no image data`);
  }
});
