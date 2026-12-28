/**
 * The processes behind a vault: the executor, which alone holds real values,
 * and the key service when it has a process of its own. Every process of a
 * Foundry project loads the application file, so nothing starts in there. The
 * runtime starts them, and closes them when it stops.
 */
import { isVaultError, VaultError, type ChannelEvent, type ChannelReply, type ChannelRequest, type VaultChannel, type VaultTool } from "glove-vault";
import type { FoundryApplicationVault } from "./vaults.js";

export class VaultProcesses {
  readonly executor: VaultChannel;
  readonly keyService?: VaultChannel;
  private readonly channels: ReadonlyArray<LateChannel>;

  constructor({ executor, keyService, testing = false }: FoundryApplicationVault, tools: ReadonlyArray<VaultTool>) {
    const first = new LateChannel(async () => {
      if (typeof executor === "function") return executor(tools);
      const { startExecutor } = await import("glove-vault/executor");
      return startExecutor({ ...executor, tools, testing });
    });
    const second = keyService && new LateChannel(async () => {
      const { executor: publicKey } = await first.request({ type: "executor.hello" });
      if (!publicKey) throw new VaultError("not_set_up", "A key service in a process of its own needs an executor to work for, and vault.executor gave another key service.");
      if (typeof keyService === "function") return keyService(publicKey);
      const { startKeyService } = await import("glove-vault/executor");
      return startKeyService({ ...keyService, executors: [publicKey], testing });
    });
    this.executor = first;
    if (second) this.keyService = second;
    this.channels = second ? [first, second] : [first];
  }

  /** Start them now, so that whatever is wrong with them shows at once. */
  async start(): Promise<void> {
    for (const channel of this.channels) await channel.open();
  }

  /** For good. What still needs them hears that they are closed. */
  async close(): Promise<void> {
    await Promise.all(this.channels.map((channel) => channel.close()));
  }
}

/** The way to a process that is started when something needs it first. */
class LateChannel implements VaultChannel {
  private opened?: Promise<VaultChannel>;
  private closed = false;
  private readonly listeners = new Set<(event: ChannelEvent) => void>();

  constructor(private readonly start: () => Promise<VaultChannel>) {}

  /** Rejects with what went wrong. The next one who needs it tries again. */
  open(): Promise<VaultChannel> {
    if (this.closed) return Promise.reject(new VaultError("executor_unavailable", "The executor was closed."));
    return this.opened ??= this.start().then((channel) => {
      channel.on((event) => { for (const listener of [...this.listeners]) listener(event); });
      return channel;
    }).catch((error: unknown) => {
      this.opened = undefined;
      throw error;
    });
  }

  async request<M extends ChannelRequest>(message: M): Promise<ChannelReply<M["type"]>> {
    const channel = await this.open().catch((error: unknown) => {
      throw isVaultError(error) ? error : new VaultError("executor_unavailable", `The executor didn't start: ${error instanceof Error ? error.message : String(error)}`);
    });
    return channel.request(message);
  }

  on(listener: (event: ChannelEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  async close(): Promise<void> {
    this.closed = true;
    await (await this.opened?.catch(() => undefined))?.close();
  }
}
