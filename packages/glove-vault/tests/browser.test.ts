// The README's sign-in tool, with a real Chrome. Left out where there is none.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { startExecutor } from "../src/executor.js";
import { createVault, MemoryVaultStore, type VaultTool } from "../src/index.js";
import { createVaultKeys, newRecoveryCode, sealSave } from "../src/keyholder.js";
import { application, rewrite } from "./support/application.js";
import { startSite } from "./support/site.js";

const CHROME = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((path) => existsSync(path));
const PASSWORD = ["a", "made", "up", "password"].join("-");
const SCREEN = `document.body.innerText + [...document.querySelectorAll("input")].map((field) => field.value).join()`;

/** A Chrome of the test's own, without a window. */
async function startChrome(t: TestContext): Promise<string> {
  const profile = await mkdtemp(join(tmpdir(), "glove-vault-chrome-"));
  const chrome = spawn(CHROME!, ["--headless=new", "--no-sandbox", "--no-first-run", "--disable-background-networking", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  t.after(async () => {
    const ended = new Promise((done) => chrome.once("exit", done));
    chrome.kill();
    await ended;
    // Its helpers may still write for a moment.
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  let said = "";
  for await (const chunk of chrome.stderr) {
    said += String(chunk);
    const port = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(said)?.[1];
    if (port) return `http://127.0.0.1:${port}`;
  }
  throw new Error(`Chrome didn't start:\n${said}`);
}

const sites = {
  /** Goes on to another page, as most do. */
  moves: `<form method="post" action="/in"><input name="user"><input name="password" type="password"><button>Go</button></form>`,
  /** Stays where it is, with the password in its field. */
  stays: `<form onsubmit="fetch('/in', { method: 'POST', body: this.password.value }); return false"><input name="password" type="password"></form>`,
  /** Writes what was typed into the page. */
  repeats: `<form onsubmit="fetch('/in', { method: 'POST', body: this.password.value }); document.querySelector('p').textContent = this.password.value; return false"><input name="password" type="password"></form><p></p>`,
};

describe("an agent with a browser", { skip: !CHROME && "There is no Chrome here." }, () => {
  for (const [name, form] of Object.entries(sites)) {
    it(`never sees the password on a page that ${name}`, async (t) => {
      const site = await startSite(t, ({ url }, response) => {
        response.setHeader("content-type", "text/html");
        // Slow, so that there is time to look while the password is in the field.
        setTimeout(() => response.end(url === "/in" ? "<p>Welcome</p>" : form), url === "/in" ? 700 : 0);
      });
      const folder = await application(t, ["sign-in.ts", "type-password.js"]);
      const browser = await startChrome(t);
      await rewrite(join(folder, "type-password.js"), "http://127.0.0.1:9222", browser);
      const { signIn } = await import(pathToFileURL(join(folder, "sign-in.ts")).href) as { signIn: VaultTool };

      const executor = await startExecutor({ folder: join(folder, "private"), keyService: true, testing: true, tools: [signIn] });
      t.after(() => executor.close());
      const vault = createVault({ owner: "jo", store: new MemoryVaultStore(), executor, testing: true });
      t.after(() => vault.close());
      const service = (await vault.keyService())!;
      await vault.addKeyholder((await createVaultKeys("jo", [{ recovery: await newRecoveryCode() }, { service }], { testing: true })).keyholders);
      const labels = { kind: "login", title: "Shop", username: "jo", binds: { origins: [site.origin], tools: [] } } as const;
      const item = await vault.completeSave(await sealSave({ labels, values: { password: PASSWORD } }, service, { testing: true }));
      vault.watch((event) => { if (event.type === "release.ask") void vault.decide(event.release.id, { allow: "once" }, { id: "jo", via: "tap" }); });

      // Glove's own browser tool, as an agent has it. By its path, because this package doesn't need it otherwise.
      const { cdpBrowser } = await import(new URL("../../glove-execution/src/cdp.ts", import.meta.url).href);
      const { webSocketDebuggerUrl: websocketUrl } = await (await fetch(`${browser}/json/version`)).json() as { webSocketDebuggerUrl: string };
      const agents = (hideWhile?: string) => {
        const adapter = cdpBrowser({ sessions: { get: async (id: string) => ({ id, websocketUrl }), settle: async () => {} }, sessionIds: ["b_1"], allowEvaluate: true, ...(hideWhile ? { hideWhile } : {}) });
        t.after(() => adapter.close());
        return async (name: string, input: object = {}): Promise<string> =>
          JSON.stringify(await adapter.operations.find((operation: { name: string }) => operation.name === name).execute({ sessionId: "b_1", ...input }));
      };
      const hidden = agents("[data-vault]");
      const bare = agents();
      const evaluate = { expression: SCREEN };
      assert.match(await hidden("navigate", { url: site.origin }), /success/);
      assert.match(await hidden("observe"), /success/);
      assert.match(await bare("observe"), /success/);

      const seen: string[] = [];
      const open: string[] = [];
      let over = false;
      const looking = Promise.all([
        (async () => { while (!over) seen.push(await hidden("observe")); })(),
        (async () => { while (!over) seen.push(await hidden("evaluate", evaluate)); })(),
        (async () => { while (!over) open.push(await bare("evaluate", evaluate)); })(),
      ]);
      const reply = await vault.call({ tool: "sign_in", args: { page: site.origin, password: { $vault: item.id } }, marks: signIn.marks, agent: { id: "helper" }, ownerStarted: true, uid: "call_1" }, { waitMs: 30_000 });
      over = true;
      await looking;

      assert.ok(reply.ok && (reply.result as { typed: boolean }).typed, JSON.stringify(reply));
      assert.ok(site.received.some(({ url, body }) => url === "/in" && body.includes(PASSWORD)), "the site got it");
      assert.ok(open.some((text) => text.includes(PASSWORD)), "there was something to hide");
      assert.ok(seen.some((text) => text.includes('"code":"hidden"')), "the agent was told to wait");
      assert.ok(!seen.some((text) => text.includes(PASSWORD)), "the agent never saw it");
      assert.ok(!JSON.stringify(reply).includes(PASSWORD));

      // The agent can go on, and nothing of the password is left. Chrome says that it closes a page before the page is gone,
      // and until then it is hidden: the agent looks again, as it is told to.
      let after = await hidden("evaluate", evaluate);
      for (const end = Date.now() + 5000; after.includes('"code":"hidden"') && Date.now() < end;) after = await hidden("evaluate", evaluate);
      assert.match(after, /success/);
      assert.ok(!after.includes(PASSWORD));
    });
  }
});
