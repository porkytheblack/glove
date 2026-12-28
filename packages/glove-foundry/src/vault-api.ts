/**
 * `/api/vaults/<owner>`: the vault of each person, for an application in a
 * process of its own. It has them as `client.vault(owner)`. Whoever can send
 * these requests can answer for that person, so they are served only when the
 * application says who may send any.
 */
import { nodeListener } from "glove-terminals/node";
import type { OwnerAccess } from "glove-vault";
import { createVaultHandler } from "glove-vault/http";
import { json, type ApiCall } from "./http-io.js";

const PLACE = /^\/api\/vaults\/([^/]+)\/[^/]+$/;

const UNGUARDED = "Foundry serves vaults only when the application has requestAuthorization. Without it every program on this machine, an agent's own shell included, could allow what agents ask for.";

/** Answers a request for a vault. False when it isn't one. */
export async function serveVaults(vaultOf: (owner: string) => OwnerAccess, guarded: boolean, { request, response, url, streams }: ApiCall): Promise<boolean> {
  const owner = PLACE.exec(url.pathname)?.[1];
  if (owner === undefined) return false;
  // As the vault's own handler says no, so that a client can tell what is wrong.
  const refuse = (status: number, code: string, message: string): true => {
    json(response, status, { error: { code, message } });
    return true;
  };
  if (!guarded) return refuse(403, "no_access", UNGUARDED);
  let vault: OwnerAccess;
  try {
    vault = vaultOf(decodeURIComponent(owner));
  } catch (cause) {
    return refuse(400, "not_set_up", cause instanceof Error ? cause.message : String(cause));
  }
  streams.add(response);
  try {
    // The application's own server sends these, and it knows who said yes.
    await nodeListener(createVaultHandler({ access: () => ({ vault, by: "as sent" }) }))(request, response);
  } finally {
    streams.delete(response);
  }
  return true;
}
