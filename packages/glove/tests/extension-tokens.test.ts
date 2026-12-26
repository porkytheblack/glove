import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTokens } from "../src/extensions";

const registries = { hooks: new Set(["stop"]), skills: new Set(["review", "git:commit"]) };

test("a bound /name becomes a placeholder; unbound names and paths stay", () => {
  const parsed = parseTokens("/review the auth code in /usr/local and /unknown", registries);
  assert.deepEqual(parsed.skills, ["review"]);
  assert.equal(parsed.replaced, "[invoked_extension__skill_review] the auth code in /usr/local and /unknown");
});

test("a namespaced /plugin:name binds as one directive", () => {
  const parsed = parseTokens("please /git:commit with a short message", registries);
  assert.deepEqual(parsed.skills, ["git:commit"]);
  assert.equal(parsed.replaced, "please [invoked_extension__skill_git:commit] with a short message");
});

test("a colon that doesn't make a bound name leaves the text alone", () => {
  for (const text of ["/git:push now", "/review: now", "see /git:", "/a:b:c"]) {
    const parsed = parseTokens(text, registries);
    assert.deepEqual(parsed.skills, [], text);
    assert.equal(parsed.replaced, text);
  }
});

test("hooks bind before skills", () => {
  const parsed = parseTokens("/stop /review", registries);
  assert.deepEqual(parsed.hooks, ["stop"]);
  assert.deepEqual(parsed.skills, ["review"]);
});
