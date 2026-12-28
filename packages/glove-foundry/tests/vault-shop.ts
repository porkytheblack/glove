// The vault of whoever a shopkeeper works for, as that person has it: what
// they save, what they are asked, and what they answer.

import { readdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { Decision, OwnerAccess, Release, VaultBinds } from "glove-vault";
import { createVaultKeys, newRecoveryCode, type UnlockedVault } from "glove-vault/keyholder";
import type { VaultShop } from "./fixtures/vault-shop.js";
import { eventually, withShop, type Shop } from "./shop.js";

/** Who the shopkeepers in the workspace `acme` work for. */
export const OWNER = "acme";
export const SECRET = "s3cret-0123456789abcdef";

/** A shop with a vault, and a site its secrets may go to. */
export async function withVault(t: Pick<TestContext, "after">, work: (shop: Shop & { readonly site: Site }) => Promise<void>, more: Omit<VaultShop, "sites"> = {}): Promise<void> {
  const site = await startSite(t);
  await withShop((shop) => work({ ...shop, site }), { vault: { ...more, sites: [site.origin] } });
}

/** Set the vault up, with a recovery code and the key service as the ways in. */
export async function openVault(foundry: { vault(owner: string): OwnerAccess }, owner = OWNER): Promise<UnlockedVault> {
  const access = foundry.vault(owner);
  const { keyholders, vault } = await createVaultKeys(owner, [{ recovery: await newRecoveryCode() }, { service: (await access.keyService())! }], {
    executors: [await access.executorKey()], testing: true,
  });
  await access.addKeyholder(keyholders);
  return vault;
}

/** Save something for these sites and tools, and get its id. */
export async function keep(access: OwnerAccess, vault: UnlockedVault, title: string, { origins = [], tools = [] }: Partial<VaultBinds>): Promise<string> {
  const item = await vault.sealItem({ labels: { kind: "secret", title, binds: { origins, tools } }, values: { value: SECRET } });
  await access.putItem(item);
  return item.id;
}

/** The next thing the person is asked. */
export function asked(access: OwnerAccess, seen: ReadonlyArray<Release> = []): Promise<Release> {
  return eventually(async () => (await access.releases({ open: true })).find(({ id }) => !seen.some((release) => release.id === id)), "the person to be asked");
}

export const decide = (access: OwnerAccess, { id }: Release, decision: Decision = { allow: "once" }): Promise<Release> => access.decide(id, decision, { id: "usr_ann", via: "app" });

export interface Site {
  readonly origin: string;
  /** How each request proved who sent it. */
  readonly received: string[];
  /** What it answers next, instead of the stock. */
  says?: string;
}

async function startSite(t: Pick<TestContext, "after">): Promise<Site> {
  const received: string[] = [];
  const server = createServer(({ headers }, response) => {
    received.push(headers.authorization ?? "nothing");
    response.end(site.says ?? JSON.stringify({ stock: 14 }));
    site.says = undefined;
  });
  await new Promise<void>((done) => server.listen(0, "localhost", done));
  t.after(() => new Promise<void>((done) => {
    server.close(() => done());
    server.closeAllConnections();
  }));
  const site: Site = { origin: `http://localhost:${(server.address() as AddressInfo).port}`, received };
  return site;
}

/** What makes an agent send a request there with a saved secret. */
export const request = (origin: string, id: string): string =>
  `[[glove_http_request ${JSON.stringify({ url: `${origin}/stock`, headers: { authorization: { $vaultText: ["Bearer ", { $vault: id }] } }, purpose: "to count the stock" })}]]`;

/** Every file below a folder that has this text in it. */
export async function filesWith(folder: string, text: string): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
  const found = await Promise.all(files.map(async (file) => (await readFile(file, "utf8").catch(() => "")).includes(text) ? file : undefined));
  return found.flatMap((file) => file ?? []);
}
