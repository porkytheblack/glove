import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { KeyedLock } from "../src/keyed-lock.js";

test("work for one key keeps its order, other keys don't wait for it, and what is for all of them has them to itself", async () => {
  const lock = new KeyedLock();
  const log: string[] = [];
  const work = (name: string, ms: number) => async () => { log.push(`${name}+`); await delay(ms); log.push(`${name}-`); return name; };
  const results = await Promise.all([
    lock.one("a", work("a1", 40)), lock.one("a", work("a2", 1)), lock.one("b", work("b1", 1)),
    lock.all(work("all", 10)), lock.all(work("all2", 1)),
    lock.one("a", work("a3", 20)), lock.one("b", work("b2", 1)),
  ]);
  assert.deepEqual(results, ["a1", "a2", "b1", "all", "all2", "a3", "b2"]);
  assert.deepEqual(log, ["a1+", "b1+", "b1-", "a1-", "a2+", "a2-", "all+", "all-", "all2+", "all2-", "a3+", "b2+", "b2-", "a3-"]);
});

test("work that fails tells its caller, and what comes next goes on", async () => {
  const lock = new KeyedLock();
  const fails = async () => { throw new Error("no"); };
  const all = [lock.one("a", fails), lock.one("a", async () => 1), lock.all(fails), lock.one("a", async () => 2), lock.all(async () => 3)];
  assert.deepEqual((await Promise.allSettled(all)).map((result) => result.status === "fulfilled" ? result.value : (result.reason as Error).message), ["no", 1, "no", 2, 3]);
});
