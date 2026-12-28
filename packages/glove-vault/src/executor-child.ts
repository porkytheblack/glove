// The program that runs as the executor. It is started by `startExecutor` or
// `startKeyService` and talks to its parent alone. It prints nothing.

import { newBootId, Engine } from "./executor/engine.js";
import { loadTools } from "./executor/handlers.js";
import { KeyService } from "./executor/key-service.js";
import { PrivateFolder } from "./executor/files.js";
import { TrustStore } from "./executor/trust-store.js";
import type { ChildConfig, FromChild, ToChild } from "./executor/config.js";
import { fromBase64url, toBase64url, wipe } from "./bytes.js";
import { isVaultError, VaultError } from "./errors.js";
import type { ChannelRequest } from "./messages.js";
import { generateSigningPair, signingKeyFromPkcs8, signingPublicKey } from "./signatures.js";

type Handle = (message: ChannelRequest) => Promise<unknown>;

// Files it makes are for this user alone.
process.umask(0o077);
// Ctrl-C reaches every program in a terminal. This one ends when its parent does, which may have work to finish first.
process.on("SIGINT", () => {});

let handle: Handle | undefined;
let end = () => {};
process.on("disconnect", () => {
  end();
  process.exit(0);
});

process.on("message", (incoming: ToChild) => {
  if ("start" in incoming) {
    start(incoming.start).then(
      (ready) => {
        handle = ready;
        send({ ready: true });
      },
      (error: unknown) => {
        process.send!({ refused: isVaultError(error) ? error.message : "It could not be set up." } satisfies FromChild, () => process.exit(1));
      },
    );
    return;
  }
  const { id, message } = incoming;
  Promise.resolve().then(() => {
    if (!handle) throw new VaultError("executor_unavailable", "The executor is not ready.");
    return handle(message);
  }).then(
    (reply) => send({ id, reply: reply ?? {} }),
    // Only words written in this package go back. Any other error may quote what it failed on.
    (error: unknown) => send({ id, error: isVaultError(error) ? { code: error.code, message: error.message } : { code: "failed", message: "The executor could not do that." } }),
  );
});

function send(message: FromChild): void {
  if (process.connected) process.send!(message);
}

async function start(config: ChildConfig): Promise<Handle> {
  const folder = new PrivateFolder(config.folder);
  const trust = new TrustStore(folder, config.keyholders);
  const boot = newBootId();

  if (config.role === "key-service") {
    const service = new KeyService({ folder, trust, executors: config.executors, testing: config.testing });
    return async (message) => {
      if (message.type === "executor.hello") return { executor: null, boot, key_service: true, tools: [] };
      if (message.type === "keyholder.note") return { trusted: Object.keys((await trust.update(message.owner, message)).trusted) };
      return askKeyService(service, message);
    };
  }

  const signer = await executorKey(folder);
  const service = config.keyService ? new KeyService({ folder, trust, executors: [signer.publicKey], testing: config.testing }) : undefined;
  const tools = await loadTools(config.tools);
  const engine = new Engine({
    tools, trust, signer, windowMs: config.windowMs, toolTimeoutMs: config.toolTimeoutMs, testing: config.testing,
    reach: { privateOrigins: new Set(config.http.privateOrigins), ...(config.http.ca ? { ca: config.http.ca } : {}) },
    limits: { timeoutMs: config.http.timeoutMs, maxResponse: config.http.maxResponse },
    emit: (event) => send({ event }),
  });
  end = () => engine.end();

  return async (message) => {
    switch (message.type) {
      case "executor.hello": return { executor: signer.publicKey, boot, key_service: service !== undefined, tools: [...tools.keys()] };
      case "keyholder.note": return { trusted: Object.keys((await trust.update(message.owner, message)).trusted) };
      case "call.open": return engine.open(message);
      case "release.answer": return engine.answer(message);
      case "call.run": return engine.run(message);
      case "call.close": return engine.close(message);
      default: return askKeyService(service, message);
    }
  };
}

function askKeyService(service: KeyService | undefined, message: ChannelRequest): Promise<unknown> {
  if (!service) throw new VaultError("no_key_service", "There is no key service here.");
  switch (message.type) {
    case "keyholder.service": return service.card(message.owner);
    case "release.ask": return service.answer(message);
    case "item.put": return service.makeItem(message);
    default: throw new VaultError("failed", "That is not something a key service does.");
  }
}

/** The key that signs releases. Devices remember its public half, so it is made once and kept. */
async function executorKey(folder: PrivateFolder): Promise<{ readonly privateKey: CryptoKey; readonly publicKey: string }> {
  interface Stored { readonly public_key: string; readonly private_key: string }
  let stored = await folder.read<Stored>("executor.json");
  if (!stored) {
    const pair = await generateSigningPair(true);
    stored = await folder.writeOnce<Stored>("executor.json", {
      public_key: await signingPublicKey(pair.publicKey),
      private_key: toBase64url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey))),
    });
  }
  const bytes = fromBase64url(stored.private_key);
  try {
    return { privateKey: await signingKeyFromPkcs8(bytes), publicKey: stored.public_key };
  } finally {
    wipe(bytes);
  }
}
