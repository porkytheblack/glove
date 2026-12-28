// Vaults in a whole Foundry: a runtime, its processes, an executor of its own,
// and a site that takes the secret.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sealSave } from "glove-vault/keyholder";
import { ann, ask, ended, eventually, hire, logged, open, requestOf, runsOf, said } from "./shop.js";
import { asked, decide, filesWith, keep, openVault, OWNER, request, SECRET, withVault } from "./vault-shop.js";

const call = (tool: string, input: unknown) => `[[${tool} ${JSON.stringify(input)}]]`;
const vault = { context: { vault: true } };

describe("an agent with a vault", () => {
  it("uses what the person saved once they allow it, and nobody else ever has the value", { timeout: 60_000 }, (t) => withVault(t, async ({ start, directory, site }) => {
    const runtime = await start();
    const access = runtime.vault(OWNER);
    await hire(runtime, "ann", vault);
    const id = await keep(access, await openVault(runtime), "Supplier", { origins: [site.origin] });

    const listed = said(await ask(runtime, "ann", call("glove_vault_list", {})));
    assert.match(String(listed), new RegExp(`"id":"${id}"`));
    assert.match(String(listed), /"title":"Supplier"/);

    const using = ask(runtime, "ann", request(site.origin, id));
    const release = await asked(access);
    assert.equal(release.agent_name, "ann's shop", "the person reads which agent it is");
    assert.equal(release.purpose, "to count the stock");
    assert.equal(release.owner_started, true);
    assert.deepEqual(site.received, []);
    await decide(access, release);

    const run = await using;
    assert.match(String(said(run)), /did: .*\\?"stock\\?":14/);
    assert.deepEqual(site.received, [`Bearer ${SECRET}`]);
    assert.equal(release.task, `turn:${run.id}`, "the work it belongs to is what began the run");

    assert.deepEqual(await filesWith(directory, SECRET), []);
    assert.ok(!JSON.stringify(runtime.observability.list({ limit: 10_000 })).includes(SECRET), "the event log has it nowhere");
    // What anybody can see of the run's requests is that it made some.
    const commands = logged(runtime, "agent.foundry.core.command").filter(({ type }) => type === "vault");
    assert.ok(commands.length >= 2);
    for (const { work } of commands) assert.deepEqual(Object.keys(work as object), ["operation"]);
  }));

  it("goes on with other work when the person takes long, and hears of it in a run of its own", { timeout: 60_000 }, (t) => withVault(t, async ({ start, site }) => {
    const runtime = await start();
    const access = runtime.vault(OWNER);
    await hire(runtime, "ann", { context: { vault: true, waitMs: 200 } });
    const id = await keep(access, await openVault(runtime), "Supplier", { origins: [site.origin] });

    const first = await ask(runtime, "ann", request(site.origin, id));
    assert.match(String(said(first)), /"state":"release_pending"/);
    await decide(access, await asked(access));
    const told = await ended(runtime, "ann", (run) => requestOf(run).source?.kind === "vault", "the run that hears of it");
    assert.match(String(said(told)), /The call of glove_http_request you were waiting for \(\S+\) went through\. What it returned:/);
    assert.match(String(said(told)), /"stock":14/);
    assert.deepEqual(requestOf(told).chain, [`turn:${first.id}`], "it goes on with the same work");
    assert.deepEqual(site.received, [`Bearer ${SECRET}`]);

    // And a no is told just the same.
    await ask(runtime, "ann", request(site.origin, id));
    await decide(access, await asked(access), { decline: true });
    const refused = await ended(runtime, "ann", (run) => requestOf(run).source?.kind === "vault" && run.id !== told.id, "the run that hears of the no");
    assert.match(String(said(refused)), /ended: The person said no\. .*\(declined\)/);
    assert.equal(site.received.length, 1);
    assert.equal((await runsOf(runtime, "ann")).length, 4, "each is told once");
  }));

  it("asks for what isn't there, and is told when the person saved it", { timeout: 60_000 }, (t) => withVault(t, async ({ start, directory, site }) => {
    const runtime = await start();
    const access = runtime.vault(OWNER);
    await hire(runtime, "ann", vault);
    await openVault(runtime);

    await ask(runtime, "ann", call("glove_vault_save", { kind: "secret", title: "Supplier", origins: [site.origin] }));
    const [wanted] = await access.saves();
    assert.equal(wanted?.labels.title, "Supplier");
    await access.completeSave(await sealSave({ id: wanted!.id, labels: wanted!.labels, values: { value: SECRET } }, (await access.keyService())!, { testing: true }));
    const told = await ended(runtime, "ann", (run) => requestOf(run).source?.kind === "vault", "the run that hears of the save");
    assert.match(String(said(told)), new RegExp(`The person saved "Supplier"\\. You can use it now: \\{"\\$vault":"${wanted!.id}"\\}`));
    assert.deepEqual(await filesWith(directory, SECRET), []);
  }));

  it("uses tools of the application that take a secret, and the ones that are marked", { timeout: 60_000 }, (t) => withVault(t, async ({ start }) => {
    const runtime = await start();
    const access = runtime.vault(OWNER);
    await hire(runtime, "ann", vault);
    const id = await keep(access, await openVault(runtime), "Billing", { tools: ["send_invoice", "rename_shop"] });

    const sending = ask(runtime, "ann", call("send_invoice", { to: "omar", key: `vault://${id}/value` }));
    const release = await asked(access);
    await decide(access, release);
    assert.match(String(said(await sending)), /a key of 23 characters/);

    // The same tool runs in the agent's own process when there is nothing to hide.
    assert.match(String(said(await ask(runtime, "ann", call("rename_shop", { name: "Corner shop" })))), /"data":"Corner shop"/);
    const renaming = ask(runtime, "ann", call("rename_shop", { name: { $vault: id } }));
    await decide(access, await asked(access, [release]));
    assert.match(String(said(await renaming)), /after a secret of 23 characters/);

    // A tool that a definition marks and the agent doesn't have is left out, and it says so.
    assert.deepEqual(logged(runtime, "agent.foundry.vault.tools.missing")[0], { tools: ["print_label"] });
    assert.match(String(said(await ask(runtime, "ann", call("place_order", { item: { $vault: id }, count: 2 })))), /doesn't take references/);
  }));

  it("can use what somebody typed on a terminal, and has a reference to it only", { timeout: 60_000 }, (t) => withVault(t, async ({ start, directory, site }) => {
    const runtime = await start();
    const access = runtime.vault(OWNER);
    await hire(runtime, "ann", vault);
    const terminal = await open(runtime, "ann", `
title: The supplier's key
tabs:
  - id: key
    label: The key
    inputs: [{ id: key, kind: secret, label: Their key }]
    buttons: [{ id: save, label: Save }]
`);
    const typed = { key: "typed", revision: terminal.revision, acts: [{ act: "tap" as const, tab: "key", button: "save", secrets: { key: SECRET } }] };
    await assert.rejects(runtime.terminals.act(terminal.id, typed, ann), { name: "VaultError" }, "there is nobody yet who could open the vault");
    await openVault(runtime);
    for (let time = 0; time < 2; time++) assert.equal((await runtime.terminals.act(terminal.id, typed, ann)).outcome, "answered");

    const told = await ended(runtime, "ann", (run) => requestOf(run).source?.kind === "terminal", "the run that hears of it");
    const id = /Their key \(key\): a secret, kept as vault:\/\/(vlt_\w+)\/value\./.exec(String(said(told)))?.[1];
    assert.deepEqual((await access.items()).map((item) => [item.id, item.labels.title, item.labels.binds]), [[id, "The supplier's key", { origins: [site.origin], tools: [] }]]);

    const using = ask(runtime, "ann", request(site.origin, id!));
    await decide(access, await asked(access));
    assert.match(String(said(await using)), /stock/);
    assert.deepEqual(site.received, [`Bearer ${SECRET}`]);
    assert.deepEqual(await filesWith(directory, SECRET), []);
    assert.ok(!JSON.stringify(runtime.observability.list({ limit: 10_000 })).includes(SECRET));
  }));

  it("hears after a restart that a call nobody had allowed came to nothing", { timeout: 60_000 }, (t) => withVault(t, async ({ start, site }) => {
    const before = await start();
    await hire(before, "ann", { context: { vault: true, waitMs: 200 } });
    const id = await keep(before.vault(OWNER), await openVault(before), "Supplier", { origins: [site.origin] });
    await ask(before, "ann", request(site.origin, id));
    await asked(before.vault(OWNER));
    await before.stop();

    const runtime = await start();
    const told = await ended(runtime, "ann", (run) => requestOf(run).source?.kind === "vault", "the run that hears of it");
    assert.match(String(said(told)), /The call of glove_http_request you were waiting for \(\S+\) ended: .*Nothing was used\./);
    assert.deepEqual(await runtime.vault(OWNER).releases({ open: true }), []);

    // The vault is as it was: the person is asked, and it opens.
    const again = ask(runtime, "ann", request(site.origin, id));
    await decide(runtime.vault(OWNER), await asked(runtime.vault(OWNER)));
    assert.match(String(said(await again)), /release_pending|stock/);
    await eventually(() => site.received.length === 1, "the request");
  }));

  it("is told again when the run that was to hear of it fails", { timeout: 60_000 }, (t) => withVault(t, async ({ start, site, failOnce }) => {
    const runtime = await start();
    const access = runtime.vault(OWNER);
    await hire(runtime, "ann", { context: { vault: true, waitMs: 200 } });
    const id = await keep(access, await openVault(runtime), "Supplier", { origins: [site.origin] });
    await ask(runtime, "ann", request(site.origin, id));
    await failOnce();
    await decide(access, await asked(access));
    const told = await ended(runtime, "ann", (run) => requestOf(run).source?.kind === "vault", "a run that gets through");
    assert.match(String(said(told)), /"stock":14/);
    assert.deepEqual((await runsOf(runtime, "ann")).filter((run) => requestOf(run).source?.kind === "vault").map(({ status }) => status), ["failed", "completed"]);
    assert.equal(site.received.length, 1, "the request had been made, and isn't made again");
  }));

  it("asks nobody any more once its run is cancelled", { timeout: 60_000 }, (t) => withVault(t, async ({ start, site }) => {
    const runtime = await start();
    const access = runtime.vault(OWNER);
    await hire(runtime, "ann", vault);
    const id = await keep(access, await openVault(runtime), "Supplier", { origins: [site.origin] });
    const run = await runtime.send("ann", "ann-chat", request(site.origin, id));
    const release = await asked(access);
    await runtime.cancel(run.id);
    await eventually(async () => (await access.releases({ open: true })).length === 0, "the question to go");
    await assert.rejects(decide(access, release), { name: "VaultError", code: "release_over" });
    assert.deepEqual(site.received, []);
    assert.equal((await runsOf(runtime, "ann")).length, 1, "and nothing is told of it");
  }));

  it("has only the tools that its definition leaves it", { timeout: 60_000 }, (t) => withVault(t, async ({ start, site }) => {
    const runtime = await start();
    const access = runtime.vault(OWNER);
    await hire(runtime, "ann", { context: { vault: true, without: "glove_http_request" } });
    const id = await keep(access, await openVault(runtime), "Supplier", { origins: [site.origin] });
    assert.match(String(said(await ask(runtime, "ann", request(site.origin, id)))), /No tool called|not found|doesn't exist|unavailable/i);
    const [{ tools }] = logged(runtime, "agent.foundry.builtins.mounted") as [{ readonly tools: ReadonlyArray<string> }];
    assert.deepEqual(tools.filter((name) => name.startsWith("glove_vault") || name.startsWith("glove_http")), ["glove_vault_list", "glove_vault_save"]);
    // An agent that has no vault has none of them.
    await hire(runtime, "omar");
    assert.match(String(said(await ask(runtime, "omar", call("glove_vault_list", {})))), /"status":"error"/);
  }));
});
