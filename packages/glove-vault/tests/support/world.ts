// A whole vault for a test: a store in files, a real executor process, the
// ways in a test asks for, and a record of everything that was said.

import { join } from "node:path";
import type { TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { startExecutor, type ExecutorOptions, type ExecutorProcess } from "../../src/executor.js";
import { FileVaultStore } from "../../src/file.js";
import { createVault, type Vault, type VaultCall, type VaultCallReply, type VaultEvent, type VaultOptions } from "../../src/index.js";
import { createDeviceKey, createVaultKeys, newRecoveryCode, type DeviceKey, type ItemLabels, type SealedItem, type UnlockedVault, type WayIn } from "../../src/keyholder.js";
import { temporaryFolder } from "./folders.js";

export const OWNER = "jo";
export const AGENT = { id: "agt_kara", name: "Kara" };

export interface World {
  readonly folder: string;
  readonly executor: ExecutorProcess;
  readonly store: FileVaultStore;
  readonly vault: Vault;
  readonly events: VaultEvent[];
  readonly problems: unknown[];
  readonly phone: DeviceKey;
  readonly recovery: string;
  /** The vault as the person's own device holds it open. */
  readonly open: UnlockedVault;
  save(labels: ItemLabels, values: Record<string, string>): Promise<SealedItem>;
  call(tool: string, args: unknown, more?: Partial<VaultCall> & { readonly waitMs?: number; readonly signal?: AbortSignal }): Promise<VaultCallReply>;
  /** The first event of this kind that fits, now or as soon as it comes. */
  heard<T extends VaultEvent["type"]>(type: T, fits?: (event: Extract<VaultEvent, { type: T }>) => boolean): Promise<Extract<VaultEvent, { type: T }>>;
}

export interface WorldOptions {
  /** The ways in besides a recovery code. Default: the key service alone. */
  readonly ways?: ReadonlyArray<"phone" | "service">;
  readonly executor?: Partial<ExecutorOptions>;
  readonly vault?: Partial<VaultOptions>;
  /** Leave the vault as it is before anybody set it up. */
  readonly empty?: boolean;
}

let calls = 0;
export const nextUid = () => `call_${++calls}`;

export async function world(t: TestContext, options: WorldOptions = {}): Promise<World> {
  const folder = await temporaryFolder(t);
  const { ways = ["service"] } = options;
  const executor = await startExecutor({ folder: join(folder, "executor"), testing: true, keyService: true, ...options.executor });
  t.after(() => executor.close());
  const store = new FileVaultStore(join(folder, "vault"));
  const problems: unknown[] = [];
  const vault = createVault({ owner: OWNER, store, executor, testing: true, onError: (error) => problems.push(error), ...options.vault });
  t.after(() => vault.close());
  const events: VaultEvent[] = [];
  t.after(vault.watch((event) => { events.push(event); }));

  const phone = await createDeviceKey("Phone");
  const recovery = await newRecoveryCode();
  const all: WayIn[] = [{ recovery }];
  if (ways.includes("phone")) all.unshift({ device: phone });
  if (ways.includes("service")) all.push({ service: (await vault.keyService())! });
  const { keyholders, vault: open } = await createVaultKeys(OWNER, all.length < 2 ? [...all, { recovery: await newRecoveryCode() }] : all, {
    executors: [executor.publicKey], testing: true,
  });
  if (!options.empty) await vault.addKeyholder(keyholders);

  return {
    folder, executor, store, vault, events, problems, phone, recovery, open,
    async save(labels, values) {
      const item = await open.sealItem({ labels, values });
      await vault.putItem(item);
      return item;
    },
    call: (tool, args, { waitMs, signal, ...more } = {}) => callOn(vault, tool, args, more, { waitMs, signal }),
    heard: (type, fits = () => true) => until(() => events.find((event): event is Extract<VaultEvent, { type: typeof type }> => event.type === type && fits(event as Extract<VaultEvent, { type: typeof type }>)), `the event ${type}`),
  };
}

export function callOn(vault: Vault, tool: string, args: unknown, more: Partial<VaultCall> = {}, { waitMs, signal }: { waitMs?: number; signal?: AbortSignal } = {}): Promise<VaultCallReply> {
  return vault.call(
    { tool, args, marks: MARKS[tool] ?? {}, agent: AGENT, ownerStarted: false, uid: nextUid(), ...more },
    { ...(waitMs === undefined ? {} : { waitMs }), ...(signal ? { signal } : {}) },
  );
}

/** Marks by tool, for the tests that call a vault without a mount. */
export const MARKS: Record<string, VaultCall["marks"]> = {
  glove_http_request: {
    headers: { version: "0.1", kinds: ["secret", "login"], destination: "url" },
    body: { version: "0.1", kinds: ["secret", "login"], destination: "url" },
  },
  glove_vault_sign: { key: { version: "0.1", kinds: ["key"], destination: "data" } },
  send: { token: { version: "0.1", kinds: ["secret", "login"], destination: "tool" } },
};

/** Wait for something that happens in another process, for at most ten seconds. */
export async function until<T>(look: () => T | undefined | Promise<T | undefined>, what: string): Promise<T> {
  for (let tries = 0; tries < 1000; tries++) {
    const found = await look();
    if (found !== undefined) return found;
    await sleep(10);
  }
  throw new Error(`Waited ten seconds for ${what}.`);
}
