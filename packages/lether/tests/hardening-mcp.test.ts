import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { StderrLog } from "../src/mcp/connections.js";
import { tempState } from "./helpers.js";

const SECRET = "stderr-secret-value-4242";

function read(path: string): string {
  try { return readFileSync(path, "utf8"); } catch { return ""; }
}

test("a secret split across two stderr chunks never reaches the log", () => {
  const path = join(tempState(), "server.log");
  const log = new StderrLog(path, [SECRET]);
  log.write("starting with token stderr-secret");
  log.write(Buffer.from("-value-4242 now\nnext line "));
  log.write("ends without a newline stderr-se");
  log.write("cret-value-4242");
  log.end();
  const text = read(path);
  assert.ok(!text.includes(SECRET), text);
  assert.ok(!text.includes("stderr-secret"), "no part of the secret is written either");
  assert.equal(text, "starting with token [redacted] now\nnext line ends without a newline [redacted]");
});

test("a line that never ends is written in bounded pieces, still redacted across the cut", () => {
  const path = join(tempState(), "server.log");
  const log = new StderrLog(path, [SECRET]);
  const filler = "x".repeat(70 * 1024);
  log.write(filler + "stderr-sec");
  assert.ok(read(path).length > 0, "a long line is not held back forever");
  log.write("ret-value-4242 tail");
  log.end();
  const text = read(path);
  assert.ok(!text.includes(SECRET));
  assert.ok(text.endsWith("[redacted] tail"), text.slice(-40));
});

test("a multibyte character split across chunks is kept whole", () => {
  const path = join(tempState(), "server.log");
  const log = new StderrLog(path, [SECRET]);
  const bytes = Buffer.from("café\n");
  log.write(bytes.subarray(0, 4));
  log.write(bytes.subarray(4));
  log.end();
  assert.equal(read(path), "café\n");
});
