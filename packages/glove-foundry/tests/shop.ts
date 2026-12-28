import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TerminalReader } from "glove-terminals";
import { install } from "../src/capabilities.js";
import { discoverAgents } from "../src/discovery.js";
import { composePlaybook, composedPlaybookRevision, materializeComposedPlaybook, type ComposedAgentPlaybookInput } from "../src/playbook.js";
import type { AgentInstance, CreateAgentInstanceOptions, FoundryRequest } from "../src/primitives.js";
import { FoundryRuntime, type FoundryRun } from "../src/runtime.js";
import type { FoundryTerminal } from "../src/terminals.js";
import { messagesRoute, paymentsApp, paymentsRoute, shopApplication } from "./fixtures/shop.js";
import { vaultShopApplication, type VaultShop } from "./fixtures/vault-shop.js";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "fixtures");

/** The person the shopkeeper works for, and somebody who was sent a link. */
export const ann: TerminalReader = { access: "full", by: { id: "usr_ann", name: "Ann", outside: false } };
export const omar: TerminalReader = { access: "full", by: { id: "usr_omar", name: "Omar", outside: true } };

/** What the shop keeps: invoices, and the payments that came in for them. */
export const DESIGN = {
  cache: "shop", version: 1, about: "Invoices and payments",
  tables: {
    invoices: { fields: {
      id: "text", customer: "text", total: "number",
      status: { type: "text", values: ["unpaid", "paid"], default: "unpaid" }, paid_at: { type: "timestamp", optional: true },
    } },
    payments: { fields: { id: "text", invoice: "text", amount: "number" } },
  },
  queries: { unpaid: { about: "Invoices nobody has paid", sql: "SELECT id, customer, total FROM invoices WHERE status = 'unpaid' ORDER BY id" } },
};

export interface Shop {
  readonly directory: string;
  /** A runtime over the shop's files. Another one after `stop` is a restart. */
  readonly start: () => Promise<FoundryRuntime>;
  readonly orders: () => Promise<Array<{ readonly item: string; readonly count: number; readonly authority: Record<string, unknown> }>>;
  /** The next request to the model fails. */
  readonly failOnce: () => Promise<void>;
}

/** A shop with a vault has one process more, so only the tests that use it have one. */
export async function withShop(work: (shop: Shop) => Promise<void>, { vault }: { readonly vault?: VaultShop } = {}): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "glove-foundry-shop-"));
  process.env.FOUNDRY_TEST_SHOP_DIR = directory;
  const agents = await discoverAgents({ agentsDir: resolve(rootDir, "shop-agents") });
  const running: FoundryRuntime[] = [];
  try {
    await work({
      directory,
      start: async () => {
        const runtime = new FoundryRuntime({
          rootDir, agents,
          application: vault ? vaultShopApplication(directory, vault) : shopApplication(directory),
          applicationFilePath: resolve(rootDir, vault ? "vault-shop.application.ts" : "shop.application.ts"),
          config: { execution: { pollIntervalMs: 10, idlePollIntervalMs: 10, maxConcurrent: 4 } },
        });
        await runtime.putRoute(paymentsRoute);
        await runtime.putRoute(messagesRoute);
        await runtime.start();
        running.push(runtime);
        return runtime;
      },
      orders: async () => (await readFile(join(directory, "orders.jsonl"), "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => JSON.parse(line)),
      failOnce: () => writeFile(join(directory, "fail"), ""),
    });
  } finally {
    for (const runtime of running) await runtime.stop().catch(() => undefined);
    delete process.env.FOUNDRY_TEST_SHOP_DIR;
    await rm(directory, { recursive: true, force: true });
  }
}

/** A playbook as an instance keeps it. */
export function playbook(input: ComposedAgentPlaybookInput) {
  const composed = composePlaybook(input);
  return materializeComposedPlaybook(composed, input.name, composedPlaybookRevision(composed));
}

/** A shopkeeper with a conversation, `<id>-chat`. */
export async function hire(runtime: FoundryRuntime, id: string, options: CreateAgentInstanceOptions = {}): Promise<AgentInstance> {
  const agent = await runtime.createAgent("shopkeeper", { id, name: `${id}'s shop`, workspaceId: "acme", installations: [install(paymentsApp)], ...options });
  await runtime.createConversation(agent.id, { id: `${id}-chat` });
  return agent;
}

export async function eventually<T>(read: () => Promise<T | undefined | null | false> | T | undefined | null | false, what: string, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value as T;
    assert.ok(Date.now() < deadline, `timed out waiting for ${what}`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 25));
  }
}

export const said = (run: FoundryRun | undefined) => (run?.output as { value?: unknown } | undefined)?.value;

/** The request a run is for. */
export const requestOf = (run: FoundryRun) => run.input as FoundryRequest;

/** Have the agent do something, and wait until it has. */
export async function ask(runtime: FoundryRuntime, id: string, text: string): Promise<FoundryRun> {
  const { id: runId } = await runtime.send(id, `${id}-chat`, text);
  const run = await runtime.waitForRun(runId, { timeoutMs: 30_000 });
  assert.equal(run?.status, "completed", `${text}: ${run?.error ?? ""}`);
  return run!;
}

/** The runs of an agent, oldest first. */
export async function runsOf(runtime: FoundryRuntime, id: string): Promise<FoundryRun[]> {
  return (await runtime.listRuns("shopkeeper")).filter((run) => run.agentId === id).sort((left, right) => left.createdAt.localeCompare(right.createdAt));
}

/** The first run of an agent that ended and answers this. */
export function ended(runtime: FoundryRuntime, id: string, matches: (run: FoundryRun) => boolean, what: string): Promise<FoundryRun> {
  return eventually(async () => (await runsOf(runtime, id)).find((run) => run.status === "completed" && matches(run)), what);
}

export async function open(runtime: FoundryRuntime, id: string, terminal: string): Promise<FoundryTerminal> {
  const before = new Set((await runtime.terminals.list({ agentId: id })).map((item) => item.id));
  const run = await ask(runtime, id, `[[say <terminal>\n${terminal.trim()}\n</terminal>]]`);
  const opened = (await runtime.terminals.list({ agentId: id })).filter((item) => !before.has(item.id));
  assert.equal(opened.length, 1, `one terminal should be open: ${String(said(run))}`);
  return opened[0]!;
}

let keys = 0;
export function press(runtime: FoundryRuntime, terminal: Pick<FoundryTerminal, "id" | "revision">, tab: string, button: string, reader: TerminalReader = ann, inputs?: Record<string, unknown>) {
  return runtime.terminals.act(terminal.id, { key: `press-${++keys}`, revision: terminal.revision, acts: [{ act: "tap", tab, button, ...(inputs ? { inputs: inputs as never } : {}) }] }, reader);
}

/** What the event log has of one kind, as the details of each. */
export const logged = (runtime: FoundryRuntime, type: string) => runtime.observability.list({ limit: 10_000 }).filter((event) => event.type === type).map(({ data }) => data as Record<string, unknown>);
