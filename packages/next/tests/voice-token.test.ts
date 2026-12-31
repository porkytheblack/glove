import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { createVoiceTokenHandler } from "../src/index";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

it("mints an ElevenLabs token at the host it is given", async () => {
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => { asked.push(url); return Response.json({ token: "t" }); }) as typeof fetch;
  for (const baseUrl of [undefined, "https://api.eu.residency.elevenlabs.io/"]) {
    const response = await createVoiceTokenHandler({ provider: "elevenlabs", type: "stt", apiKey: "key", baseUrl })(new Request("http://app.test"));
    assert.deepEqual(await response.json(), { token: "t" });
  }
  assert.deepEqual(asked, [
    "https://api.elevenlabs.io/v1/single-use-token/realtime_scribe",
    "https://api.eu.residency.elevenlabs.io/v1/single-use-token/realtime_scribe",
  ]);
});
