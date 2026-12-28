import { join } from "node:path";
import { Effect } from "effect";
import { markTool, vaultTool } from "glove-vault";
import { FileVaultStore } from "glove-vault/file";
import { z } from "zod";
import { shopApplication, shopTerminals } from "./shop.js";

/** What the shopkeeper can do with a secret besides web requests: a tool of its own, and one it has already. */
export const shopVaultTools = [
  vaultTool({
    name: "send_invoice",
    description: "Send an invoice, signed with the key of the billing service",
    inputSchema: z.object({ to: z.string(), key: z.string() }),
    accepts: { key: { kinds: ["secret"], destination: "tool" } },
    handler: new URL("./vault-tools/send-invoice.mjs", import.meta.url),
  }),
  markTool({ name: "rename_shop", server: "the town's register", accepts: { name: { kinds: ["secret"], destination: "tool" } }, handler: new URL("./vault-tools/rename-shop.mjs", import.meta.url) }),
  markTool({ name: "print_label", server: "the printer", accepts: { text: { kinds: ["secret"], destination: "tool" } }, handler: new URL("./vault-tools/rename-shop.mjs", import.meta.url) }),
];

export interface VaultShop {
  /** The sites on this computer that get secrets. */
  readonly sites?: ReadonlyArray<string>;
  /** What a program has to send to be let in over HTTP. Without it anybody on this computer is. */
  readonly password?: string;
}

/** The shop, with a vault for whoever each shopkeeper works for. */
export const vaultShopApplication = (directory: string, { sites = [], password }: VaultShop = {}) => shopApplication(directory, {
  terminals: { ...shopTerminals(directory), keepSecret: (_value, { terminal, saveInVault }) => saveInVault({ title: terminal.document.title, origins: sites }) },
  vault: {
    store: new FileVaultStore(join(directory, "vault")),
    executor: { folder: join(directory, "executor"), keyService: true, http: { privateOrigins: sites } },
    tools: shopVaultTools,
    testing: true,
  },
  ...(password === undefined ? {} : { requestAuthorization: { identifier: "shop", authorize: ({ authorization }) => Effect.succeed(authorization === `Bearer ${password}`) } }),
});
