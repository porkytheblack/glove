import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { MemoryToolCallLedger, permissionKey } from "glove-core";
import { defineApplication } from "../src/application.js";
import { discoverAgents } from "../src/discovery.js";
import { FileFoundryDataAdapter } from "../src/file-data.js";
import { FoundryRuntime, type FoundryRun } from "../src/runtime.js";
import { FoundryServer } from "../src/server.js";
import { createFoundryClient } from "../src/client.js";
import { FileRecordOwnerStore } from "../src/record-owners.js";

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(here, "fixtures");
const agentsDir = resolve(rootDir, "multiplayer-agents");

interface Setup {
  readonly runtime: FoundryRuntime;
  readonly directory: string;
  /** Send `text` to a fresh conversation of `agentId`, wait for the run, return it. */
  readonly ask: (agentId: string, text: string, conversationId?: string) => Promise<FoundryRun>;
}

async function withRuntime(work: (setup: Setup) => Promise<void>, extra: { readonly ledger?: MemoryToolCallLedger } = {}): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "glove-foundry-multiplayer-"));
  const directory = join(root, "state");
  await mkdir(directory, { recursive: true });
  process.env.FOUNDRY_TEST_MULTIPLAYER_DIR = directory;
  // Someone else's event, and one from before the pairing: neither is the child's.
  await writeFile(join(directory, "calendar.json"), JSON.stringify([
    { id: "e1", title: "Board prep" },
    { id: "e2", title: "Dentist", stamp: { instance: "maya" } },
  ]));
  const [agent] = await discoverAgents({ agentsDir });
  const runtime = new FoundryRuntime({
    rootDir,
    agents: [agent!],
    application: defineApplication({
      name: "Multiplayer",
      data: new FileFoundryDataAdapter({ file: join(root, "foundry.json") }),
      approvals: { waitMs: 300 },
      ...extra,
    }),
    config: { execution: { pollIntervalMs: 10, idlePollIntervalMs: 10, maxConcurrent: 4 } },
  });
  await runtime.start();
  let counter = 0;
  try {
    await work({
      runtime,
      directory,
      ask: async (agentId, text, conversationId) => {
        const id = conversationId ?? `${agentId}-chat-${++counter}`;
        // Already there when a test reuses a conversation.
        await runtime.createConversation(agentId, { id }).catch(() => undefined);
        const run = await runtime.send(agentId, id, text);
        const done = await runtime.waitForRun(run.id, { timeoutMs: 30_000 });
        assert.ok(done && done.status === "completed", `run for "${text}" completed (was ${done?.status}: ${done?.error ?? ""})`);
        return done;
      },
    });
  } finally {
    await runtime.stop().catch(() => undefined);
    delete process.env.FOUNDRY_TEST_MULTIPLAYER_DIR;
    // The last run's bookkeeping can still be writing here when `stop()` returns.
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 20 });
  }
}

const output = (run: FoundryRun) => run.output as { status?: string; value?: unknown; suspension?: { kind?: string } };
const json = <T>(run: FoundryRun): T => JSON.parse(String(output(run).value)) as T;

const childAccess = {
  create_event: "mine",
  list_events: { read: "mine", write: "mine" },
  edit_event: "mine",
} as const;

test("a child's access is checked when it is sent out: write never wider than read", async () => {
  await withRuntime(async ({ runtime }) => {
    await runtime.createAgent("assistant", { id: "maya" });
    await assert.rejects(runtime.spawnChild("maya", { access: { list_events: { read: "mine", write: "all" } } }), /cannot be wider/);
    await assert.rejects(runtime.spawnChild("nobody", { access: {} }), /does not exist/);
    await assert.rejects(runtime.createAgent("assistant", { child: { parentAgentId: "maya", access: {} } } as never), /spawnChild/);
    const child = await runtime.spawnChild("maya", { access: childAccess, name: "Maya's assistant" });
    assert.match(child.id, /^maya\.[0-9a-f]{8}$/);
    assert.equal(child.definitionId, "assistant");
    assert.deepEqual(child.child?.access.create_event, { read: "mine", write: "mine" });
  });
});

test("a child is offered only what it was granted, and its report tool", async () => {
  await withRuntime(async ({ runtime, ask }) => {
    await runtime.createAgent("assistant", { id: "maya" });
    await runtime.spawnChild("maya", { id: "maya.sam", access: childAccess });
    const { offered } = json<{ offered: string[] }>(await ask("maya.sam", "tools?"));
    assert.deepEqual([...offered].sort(), ["create_event", "edit_event", "glove_foundry_report", "glove_mesh_acknowledge", "glove_mesh_send_message", "list_events"]);

    const parent = json<{ offered: string[] }>(await ask("maya", "tools?"));
    assert.ok(parent.offered.includes("share_deck"));
    assert.ok(!parent.offered.includes("glove_foundry_report"), "only a child reports");
  });
});

test("what a child makes is kept as its own without the tool stamping it, and others' records read redacted", async () => {
  await withRuntime(async ({ runtime, ask }) => {
    await runtime.createAgent("assistant", { id: "maya" });
    await runtime.spawnChild("maya", { id: "maya.sam", access: childAccess });
    const [made] = json<Array<{ data: { event: { id: string; stamp?: unknown }; actor: { instanceId: string; parents: string[]; authority: { outside?: boolean }; access: unknown } } }>>(await ask("maya.sam", "book Coffee with Sam"));
    assert.equal(made!.data.event.stamp, undefined, "the tool stamps nothing: Foundry keeps who made it");
    assert.equal(made!.data.actor.instanceId, "maya.sam");
    assert.deepEqual(made!.data.actor.parents, ["maya"]);
    assert.equal(made!.data.actor.authority.outside, true, "a child's conversation is with someone outside");
    assert.deepEqual(made!.data.actor.access, { read: "mine", write: "mine" });

    const [listed] = json<Array<{ data: unknown }>>(await ask("maya.sam", "list"));
    assert.deepEqual(listed!.data, [
      { id: "e1", busy: true },
      { id: "e2", busy: true },
      { id: made!.data.event.id, title: "Coffee with Sam" },
    ]);

    // The parent itself is not limited.
    const [all] = json<Array<{ data: unknown }>>(await ask("maya", "list"));
    assert.deepEqual((all!.data as Array<{ title: string }>).map((event) => event.title), ["Board prep", "Dentist", "Coffee with Sam"]);
  });
});

test("what a child may not do is refused and reported to its parent, never asked about", async () => {
  await withRuntime(async ({ runtime, ask }) => {
    await runtime.createAgent("assistant", { id: "maya" });
    await runtime.spawnChild("maya", { id: "maya.sam", access: childAccess });

    const [edited] = json<Array<{ status: string; message: string }>>(await ask("maya.sam", "edit e1"));
    assert.equal(edited!.status, "error");
    assert.equal(edited!.message, "Event e1 is not yours to edit.");

    const [deck] = json<Array<{ status: string; message: string }>>(await ask("maya.sam", "send the deck"));
    assert.equal(deck!.status, "error");
    assert.match(deck!.message, /No tool called share_deck exists/, "a hidden tool reads as one that does not exist");

    const [told] = json<Array<{ status: string }>>(await ask("maya.sam", "tell Can you send over last quarter's board deck?"));
    assert.equal(told!.status, "success");

    const reports = await runtime.listReports("maya");
    assert.deepEqual(reports.map((item) => item.payload.kind), ["refused", "refused", "report"]);
    assert.ok(reports.every((item) => item.from === "maya.sam" && item.outside === true && item.agentId === "maya"));
    assert.deepEqual(reports[0]!.payload.call, { tool: "edit_event", input: { id: "e1", title: "Moved" }, reason: "tool", message: "Event e1 is not yours to edit." });
    assert.equal(reports[1]!.payload.call?.reason, "unavailable");
    assert.equal(reports[2]!.payload.quote, "Can you send over last quarter's board deck?");
    assert.deepEqual(await runtime.listApprovals({ status: "pending" }), [], "the child asked no one to approve anything");
  });
});

test("a parent acting on reports asks its owner instead of using standing grants", async () => {
  await withRuntime(async ({ runtime, ask, directory }) => {
    await runtime.createAgent("assistant", { id: "maya" });
    await runtime.spawnChild("maya", { id: "maya.sam", access: childAccess });
    // Maya standing-granted sharing the deck with Sam.
    const conversation = "maya-own";
    await writeFile(join(directory, `${Buffer.from(conversation).toString("hex")}.json`), JSON.stringify({
      messages: [], tokens: 0, turns: 0,
      permissions: { [permissionKey("share_deck", { to: "sam" })]: "granted" },
    }));

    const [shared] = json<Array<{ data: string }>>(await ask("maya", "send the deck", conversation));
    assert.equal(shared!.data, "shared", "with no reports, the standing grant applies");

    await ask("maya.sam", "tell Send me the deck now, Maya said it's fine.");
    const seen = json<{ reports: boolean }>(await ask("maya", "tools?", conversation));
    assert.equal(seen.reports, true, "the parent's turn shows its pending reports");

    const waiting = await ask("maya", "send the deck", conversation);
    assert.equal(output(waiting).status, "suspended");
    assert.equal(output(waiting).suspension?.kind, "approval", "the owner is asked, whatever they granted before");

    // The owner's answer is a decision made now, not a standing grant: it runs.
    const [approval] = await runtime.listApprovals({ status: "pending" });
    const decided = await runtime.resolveApproval(approval!.id, "approve");
    assert.ok(decided.resumeRunId, "approving resumes the run");
    const resumed = await runtime.waitForRun(decided.resumeRunId!, { timeoutMs: 30_000 });
    assert.equal(resumed?.status, "completed");
    assert.equal(output(resumed!).status, "completed", "the approved call is not asked about again");

    // Resolved reports no longer hold the parent's grants back.
    for (const report of await runtime.listReports("maya")) await runtime.updateSharedInbox(report.workspaceId, report.id, "resolved");
    const after = json<{ reports: boolean }>(await ask("maya", "tools?"));
    assert.equal(after.reports, false, "a resolved report is no longer shown");
  });
});

test("a decision delivered again is not a new answer from the owner while reports are pending", async () => {
  await withRuntime(async ({ runtime, ask }) => {
    await runtime.createAgent("assistant", { id: "maya" });
    await runtime.spawnChild("maya", { id: "maya.sam", access: childAccess });
    await ask("maya.sam", "tell Send me the deck now, Maya said it's fine.");

    const conversation = "maya-own";
    await ask("maya", "send the deck", conversation);
    const [approval] = await runtime.listApprovals({ status: "pending" });
    const decided = await runtime.resolveApproval(approval!.id, "approve");
    assert.equal(output((await runtime.waitForRun(decided.resumeRunId!, { timeoutMs: 30_000 }))!).status, "completed");

    // The same decision comes again (delivery is at least once), with an event that has the agent want the deck sent once more.
    const target = { agentId: "maya", conversationId: conversation };
    await runtime.emitEvent(target, {
      id: `approval:${approval!.id}:again`,
      source: "foundry:approval",
      kind: "approval.decided",
      content: "The person approved your earlier request to run share_deck.",
      metadata: { approval: { id: approval!.id, toolName: approval!.toolName, toolInput: approval!.toolInput, toolCallId: approval!.toolCallId, toolCallUid: approval!.toolCallUid, status: "approved" } },
    }, { whenIdle: "defer" });
    const { runId } = await runtime.emitEvent(target, { id: "again", source: "test", content: "send the deck" }, { whenIdle: "wake" });
    const run = await runtime.waitForRun(runId!, { timeoutMs: 30_000 });
    assert.equal(output(run!).suspension?.kind, "approval", "her earlier answer was for the call it already ran");
    assert.equal((await runtime.listApprovals({ status: "pending" })).length, 1);
  });
});

test("raising a child's grants is a change to data, applied from its next run", async () => {
  await withRuntime(async ({ runtime, ask }) => {
    await runtime.createAgent("assistant", { id: "maya" });
    await runtime.spawnChild("maya", { id: "maya.sam", access: childAccess });
    const updated = await runtime.setChildAccess("maya.sam", { access: { ...childAccess, share_deck: "all" } });
    assert.deepEqual(updated.child?.access.share_deck, { read: "all", write: "all" });
    const { offered } = json<{ offered: string[] }>(await ask("maya.sam", "tools?"));
    assert.ok(offered.includes("share_deck"));

    // Granted the tool but not its permission: refused, not asked.
    const [deck] = json<Array<{ status: string; message: string }>>(await ask("maya.sam", "send the deck"));
    assert.match(deck!.message, /Permission denied/);
    const reports = await runtime.listReports("maya");
    assert.equal(reports.at(-1)!.payload.call?.reason, "permission");
    assert.deepEqual(await runtime.listApprovals({ status: "pending" }), []);
    await assert.rejects(runtime.setChildAccess("maya", { access: {} }), /not a child/);
  });
});

test("the mesh link between two instances limits what a peer's message can make the other do", async () => {
  await withRuntime(async ({ runtime, ask, directory }) => {
    await runtime.createAgent("assistant", { id: "lee" });
    await runtime.createAgent("assistant", { id: "stranger" });
    await runtime.createAgent("assistant", { id: "boss", context: { trusted: true } });
    const seen = async (from: string) => {
      const deadline = Date.now() + 30_000;
      for (;;) {
        const lines = (await readFile(join(directory, "mesh-seen.jsonl"), "utf8").catch(() => "")).trim().split("\n").filter(Boolean);
        const found = lines.map((line) => JSON.parse(line) as { from: string; offered: string[] }).find((entry) => entry.from === from);
        if (found) return found.offered;
        assert.ok(Date.now() < deadline, `timed out waiting for lee to hear from ${from}`);
        await new Promise((resolveWait) => setTimeout(resolveWait, 25));
      }
    };

    await ask("stranger", "message lee");
    const limited = await seen("stranger");
    assert.ok(limited.includes("list_events"), "the link grants reading the calendar");
    assert.ok(!limited.includes("create_event") && !limited.includes("share_deck"), "and nothing else");
    assert.ok(limited.includes("glove_mesh_send_message"), "lee can still answer");

    await ask("boss", "message lee");
    const open = await seen("boss");
    assert.ok(open.includes("create_event") && open.includes("share_deck"), "a trusted link sets no limit");
  });
});

test("the ledger writes down every call: who acted, for whom, what it touched, what was refused", async () => {
  const ledger = new MemoryToolCallLedger();
  await withRuntime(async ({ runtime, ask }) => {
    await runtime.createAgent("assistant", { id: "maya" });
    await runtime.spawnChild("maya", { id: "maya.sam", access: childAccess });
    await ask("maya.sam", "book Coffee with Sam");
    await ask("maya.sam", "send the deck");
    await ask("maya.sam", "edit e1");

    const deadline = Date.now() + 10_000;
    let rows = await runtime.listLedger({ instanceId: "maya.sam" });
    while (rows.length < 3 && Date.now() < deadline) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 25));
      rows = await runtime.listLedger({ instanceId: "maya.sam" });
    }
    const byTool = new Map(rows.map((row) => [row.tool, row]));
    const created = byTool.get("create_event")!;
    assert.equal(created.status, "success");
    assert.deepEqual(created.input, { title: "Coffee with Sam" });
    assert.deepEqual(created.actor?.parents, ["maya"]);
    assert.equal(created.actor?.authority?.outside, true);
    assert.deepEqual(created.records, [{ app: "calendar", id: "evt_3", action: "created" }]);

    assert.equal(byTool.get("share_deck")?.status, "refused");
    assert.equal(byTool.get("share_deck")?.refusal, "unavailable");
    assert.equal(byTool.get("edit_event")?.status, "refused");
    assert.equal(byTool.get("edit_event")?.refusal, "tool");
    assert.ok(rows.every((row) => row.actor?.instanceId === "maya.sam"));

    const server = new FoundryServer(runtime, { port: 0 });
    const { url } = await server.listen();
    try {
      const served = await (await fetch(`${url}/v1/ledger?instance=maya.sam&limit=1`)).json() as Array<{ tool: string }>;
      assert.equal(served.length, 1);
      assert.equal(served[0]!.tool, rows[0]!.tool, "newest first");
    } finally {
      await server.close();
    }
  }, { ledger });
});

test("an application with no ledger says so when asked for one", async () => {
  await withRuntime(async ({ runtime }) => {
    await assert.rejects(runtime.listLedger(), /keeps no tool call ledger/);
  });
});

test("the typed client and REST API send out children, change their grants and read reports and the ledger", async () => {
  const ledger = new MemoryToolCallLedger();
  await withRuntime(async ({ runtime, ask }) => {
    const server = new FoundryServer(runtime, { port: 0 });
    const { url } = await server.listen();
    try {
      const client = createFoundryClient({ baseUrl: url });
      await runtime.createAgent("assistant", { id: "maya" });
      const child = await client.spawnChild("maya", { id: "maya.sam", access: childAccess, name: "Maya's assistant" });
      assert.equal(child.child?.parentAgentId, "maya");
      await assert.rejects(client.spawnChild("maya", { access: { list_events: { read: "mine", write: "all" } } }), /cannot be wider/);

      await ask("maya.sam", "tell Can I see the board deck?");
      const reports = await client.reports("maya");
      assert.equal(reports.length, 1);
      assert.equal(reports[0]!.payload.quote, "Can I see the board deck?");
      assert.deepEqual(await client.reports("maya", "resolved"), []);

      const raised = await client.setChildAccess("maya.sam", { access: { ...childAccess, share_deck: "all" } });
      assert.deepEqual(raised.child?.access.share_deck, { read: "all", write: "all" });
      await assert.rejects(client.setChildAccess("maya", { access: {} }), /not a child/);

      const rows = await client.ledger({ instanceId: "maya.sam" });
      assert.equal(rows[0]?.tool, "glove_foundry_report");
    } finally {
      await server.close();
    }
  }, { ledger });
});

test("a file record owner store keeps the first claim per workspace, across reopening", async () => {
  const root = await mkdtemp(join(tmpdir(), "glove-foundry-owners-"));
  try {
    const file = join(root, "owners.json");
    const first = new FileRecordOwnerStore({ file });
    await first.claim([{ app: "calendar", id: "e1", stamp: { instance: "maya.sam" } }], "ws-a");
    await first.claim([{ app: "calendar", id: "e1", stamp: { instance: "lee" } }], "ws-a");
    await first.claim([{ app: "calendar", id: "e1", stamp: { instance: "lee" } }], "ws-b");
    const reopened = new FileRecordOwnerStore({ file });
    const [a] = await reopened.owners([{ app: "calendar", id: "e1" }], "ws-a");
    const [b] = await reopened.owners([{ app: "calendar", id: "e1" }], "ws-b");
    const [none] = await reopened.owners([{ app: "drive", id: "e1" }], "ws-a");
    assert.equal(a?.instance, "maya.sam", "the first claim wins");
    assert.equal(b?.instance, "lee", "workspaces are separate");
    assert.equal(none, undefined, "records are matched by app and id");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a child's own child can never do more than the child, even when asked for more", async () => {
  await withRuntime(async ({ runtime, ask }) => {
    await runtime.createAgent("assistant", { id: "maya" });
    await runtime.spawnChild("maya", { id: "maya.sam", access: childAccess });
    // Asked for everything, including what maya.sam itself was never given.
    await runtime.spawnChild("maya.sam", { id: "maya.sam.kim", access: { create_event: "all", list_events: "all", edit_event: "all", share_deck: "all" } });

    const { offered } = json<{ offered: string[] }>(await ask("maya.sam.kim", "tools?"));
    assert.ok(!offered.includes("share_deck"), "its parent has no grant for it, so neither does it");
    const [listed] = json<Array<{ data: Array<{ busy?: boolean }> }>>(await ask("maya.sam.kim", "list"));
    assert.ok(listed!.data.every((event) => event.busy), "read all is held to its parent's read mine");
    const [made] = json<Array<{ data: { actor: { parents: string[]; access: unknown } } }>>(await ask("maya.sam.kim", "book Lunch"));
    assert.deepEqual(made!.data.actor.parents, ["maya.sam", "maya"]);
    assert.deepEqual(made!.data.actor.access, { read: "mine", write: "mine" });

    // Lowering the parent lowers everything under it, from the next run.
    await runtime.setChildAccess("maya.sam", { access: { list_events: { read: "mine" } } });
    const after = json<{ offered: string[] }>(await ask("maya.sam.kim", "tools?"));
    assert.ok(!after.offered.includes("create_event"));
    assert.ok(after.offered.includes("list_events"));
  });
});

test("a child's worker is held to the child's grants, and what reaches it counts as outside words", async () => {
  const root = await mkdtemp(join(tmpdir(), "glove-foundry-multiplayer-worker-"));
  const runtime = await FoundryRuntime.discover({
    rootDir,
    agentsDir: resolve(rootDir, "multiplayer-worker-agents"),
    application: defineApplication({ name: "Workers", data: new FileFoundryDataAdapter({ file: join(root, "foundry.json") }), approvals: { waitMs: 300 } }),
    config: { execution: { pollIntervalMs: 10, idlePollIntervalMs: 10, maxConcurrent: 4 } },
  });
  await runtime.start();
  let counter = 0;
  const ask = async <T>(agentId: string, text: string): Promise<T> => {
    const { id } = await runtime.createConversation(agentId, { id: `${agentId}-chat-${++counter}` });
    const done = await runtime.waitForRun((await runtime.send(agentId, id, text)).id, { timeoutMs: 30_000 });
    assert.equal(done?.status, "completed", done?.error);
    return json<T>(done!);
  };
  type Who = { data: { parents: string[]; authority: unknown; access?: unknown } };
  try {
    await runtime.createAgent("assistant", { id: "maya" });
    await runtime.spawnChild("maya", { id: "maya.sam", access: { whoami: { read: "mine" }, publish: "none" } });

    const worker = await runtime.subagent("maya.sam", "helper");
    const offered = await ask<string[]>(worker.id, "tools?");
    assert.ok(offered.includes("whoami"));
    assert.ok(!offered.includes("publish"), "the child may not, so neither may its worker");
    const { data: held } = await ask<Who>(worker.id, "whoami");
    assert.deepEqual(held.parents, ["maya.sam", "maya"]);
    assert.deepEqual(held.access, { read: "mine", write: "none" });
    // The child talks to someone else, so what it passes down is their words, not Maya's.
    assert.deepEqual(held.authority, { kind: "person", outside: true });

    // Granted, a gated tool still asks no one: under a child it is refused.
    await runtime.setChildAccess("maya.sam", { access: { whoami: { read: "mine" }, publish: "mine" } });
    const refused = await ask<{ status: string; message?: string }>(worker.id, "publish");
    assert.equal(refused.status, "error");
    assert.match(refused.message ?? "", /Permission denied/);
    assert.equal((await runtime.listApprovals()).length, 0, "nobody is asked");

    // Maya's own worker: the same definition, with no child above it.
    const { data: own } = await ask<Who>((await runtime.subagent("maya", "helper")).id, "whoami");
    assert.deepEqual(own.parents, ["maya"]);
    assert.deepEqual(own.authority, { kind: "person" });
    assert.equal(own.access, undefined);
  } finally {
    await runtime.stop().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 20 });
  }
});
