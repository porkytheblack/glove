import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { crc32, deflateSync } from "node:zlib";
import {
  ScriptedModel, VARIANTS, VISION_BRIEF, decideVision, fetchOpenRouterModel, parseVisionSetting, recordAttempt, studioProcess,
  studioReportTask, studioSiteTask, studioTaskWithVision, syntheticReportSources, syntheticSiteSources, writeAttemptRecord, type BenchTask,
} from "../src/index.js";
import { processNarrative } from "../src/studio/process.js";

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

const listing = (data: unknown) => (async () => new Response(JSON.stringify({ data }), { status: 200 })) as unknown as typeof fetch;

test("--vision: on, off and auto (the default); anything else is refused", () => {
  assert.equal(parseVisionSetting(undefined), "auto");
  assert.equal(parseVisionSetting("on"), "on");
  assert.equal(parseVisionSetting("off"), "off");
  assert.equal(parseVisionSetting("yes"), undefined);
});

test("--vision auto reads the model's input modalities from OpenRouter's list; on and off are taken as given", async () => {
  const data = [
    { id: "vendor/sees", architecture: { input_modalities: ["text", "image"] }, top_provider: { max_completion_tokens: 8000 } },
    { id: "vendor/blind", architecture: { input_modalities: ["text"] } },
  ];
  const sees = await fetchOpenRouterModel("vendor/sees", listing(data));
  assert.ok(sees && !(sees instanceof Error));
  assert.equal(sees.top_provider?.max_completion_tokens, 8000, "the same entry serves the output limit");
  assert.equal(decideVision("auto", "openrouter", sees).vision, true);
  assert.equal(decideVision("auto", "openrouter", await fetchOpenRouterModel("vendor/blind", listing(data))).vision, false);
  const missing = decideVision("auto", "openrouter", await fetchOpenRouterModel("vendor/unknown", listing(data)));
  assert.equal(missing.vision, false);
  assert.match(missing.note!, /not in OpenRouter's model list/);
  const failing = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
  const failed = decideVision("auto", "openrouter", await fetchOpenRouterModel("vendor/sees", failing));
  assert.equal(failed.vision, false);
  assert.match(failed.note!, /could not read OpenRouter's model list \(offline\)/);
  assert.equal(decideVision("auto", "anthropic", undefined).vision, false);
  assert.equal(decideVision("on", "anthropic", undefined).vision, true);
  assert.equal(decideVision("off", "openrouter", sees).vision, false);
});

test("the studio briefs mention looking at images only with vision on", () => {
  for (const make of [(vision?: boolean) => studioReportTask({ sources: syntheticReportSources(), ...(vision !== undefined ? { vision } : {}) }), (vision?: boolean) => studioSiteTask({ sources: syntheticSiteSources(), ...(vision !== undefined ? { vision } : {}) })]) {
    const off = make();
    const on = make(true);
    assert.ok(!off.prompt.includes(VISION_BRIEF) && !String(off.assets!()["README.md"]).includes(VISION_BRIEF));
    assert.ok(on.prompt.endsWith(VISION_BRIEF) && String(on.assets!()["README.md"]).includes(VISION_BRIEF));
  }
  const site = studioSiteTask({ sources: syntheticSiteSources() });
  assert.equal(studioTaskWithVision(site, false), site);
  assert.ok(studioTaskWithVision({ ...site, id: "studio-site" }, true).prompt.includes(VISION_BRIEF));
});

/** A task whose fixture holds screenshots of "its output" and an image among the sources. */
const shotsTask: BenchTask = {
  id: "vision-shots",
  kind: "site",
  title: "Look at screenshots",
  files: { "README.md": "# shots\n" },
  assets: () => ({ "shots/desktop.png": png(64, 40), "shots/phone.png": png(20, 40), "sources/figure.png": png(30, 30) }),
  prompt: "Compare the screenshots.",
  check: { assert: () => [] },
  settings: { mode: "accept-edits" },
  reference: [],
};

const shotsScript = {
  root: [
    { call: "read", input: { files: ["shots/desktop.png", "sources/figure.png"] } },
    { call: "read", input: { path: "shots/phone.png" } },
    { say: "The phone layout stacks the columns." },
  ],
};

test("a run records its vision setting in the trace and attempt.json, and the process counts the images of its output the model was shown", async () => {
  for (const vision of [true, false]) {
    const { trace } = await recordAttempt(shotsTask, { model: new ScriptedModel(shotsScript as never), label: "scripted", scripted: true, variant: VARIANTS.baseline!, vision });
    assert.equal(trace.vision, vision);
    assert.ok(!JSON.stringify(trace).includes("iVBORw0KGgo"), "no image data in the trace");
    const p = studioProcess(trace);
    assert.equal(p.looked.imageReads, 3);
    assert.equal(p.looked.imagesSeen, vision ? 2 : 0, "shots/desktop.png and shots/phone.png; the source figure is not its output");
    assert.equal(p.looked.imageReadsRefused, vision ? 0 : 3);
    assert.ok(processNarrative(p).some((line) => line.includes(`images of its output seen ${vision ? 2 : 0}`)));
    const dir = mkdtempSync(join(tmpdir(), "lether-bench-vision-"));
    try {
      writeAttemptRecord(dir, trace, join(dir, "trace.json"));
      assert.equal(JSON.parse(readFileSync(join(dir, "attempt.json"), "utf8")).vision, vision);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("process: a read Lether refused as binary (before images could be shown) counts as not shown", () => {
  const trace = {
    task: "studio-site", modelCalls: [],
    toolCalls: [{ tool: "read", input: JSON.stringify({ path: "shots/desktop.png" }), decision: "allow", ok: false, result: "shots/desktop.png is a binary file." }],
  };
  const p = studioProcess(trace as never);
  assert.deepEqual([p.looked.imageReads, p.looked.imageReadsRefused, p.looked.imagesSeen], [1, 1, 0]);
});
