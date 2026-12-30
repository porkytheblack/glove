/**
 * Terminals in the runtime, the one process that stays. A run opens a terminal
 * and ends. What people do comes in here, perhaps weeks later: it is stored,
 * whoever has the terminal open sees it, and the conversation it belongs to
 * is told. The calls of buttons are left to the run that hears of them, since
 * that is where the agent has its tools.
 */
import { Effect } from "effect";
import {
  agentOf, agentsWithWork, createTerminals, UnknownTerminalError,
  type ActReply, type ActRequest, type AgentTerminals, type StoredFile, type StoredTerminal, type TerminalCaches, type TerminalObject, type TerminalReader, type TerminalStore,
} from "glove-terminals";
import { chainLink, type FoundryCause } from "./chain.js";
import type { FoundryTerminalDelivery } from "./delegation.js";
import { shownAs } from "./owners.js";
import type { AgentInstance, FoundryDataAdapter } from "./primitives.js";
import type { FoundryTerminalChanged } from "./terminal-run.js";
import {
  foundryTerminal, placeOf, terminalStoreOf, terminalsConfig,
  type FoundryTerminal, type FoundryTerminalFilter, type FoundryTerminals, type FoundryVaultedSecret, type TerminalsApplication,
} from "./terminals.js";

export interface TerminalHostOptions {
  readonly application: TerminalsApplication;
  readonly data: FoundryDataAdapter;
  /** The caches of an agent, when the application has any. {@link TerminalHost.show} says when records in them change. */
  readonly caches?: (agentId: string) => Omit<TerminalCaches, "watch">;
  /**
   * Hand a conversation what people did. Resolves once that can't be lost any
   * more, and the same `deliveryId` twice is one. False when the conversation
   * is gone.
   */
  readonly deliver: (conversationId: string, delivery: FoundryTerminalDelivery & FoundryCause) => Promise<boolean>;
  /** Put a secret into the vault of whoever the agent works for, once for each `key`, and give back a reference to it. */
  readonly saveInVault: (agent: AgentInstance, value: string, key: string, item: FoundryVaultedSecret) => Promise<string>;
  /** Something to see in the event log. `agent` is the definition. */
  readonly report: (event: { readonly type: string; readonly agent?: string; readonly data: Readonly<Record<string, unknown>> }) => void;
}

/** The terminals of one agent. */
interface Served {
  readonly terminals: AgentTerminals;
  /** What it does when records it may show have changed. */
  readonly refresh: Set<(event: { readonly cache: string }) => void>;
  /** The instance as it was last read: its name is shown to people. */
  agent?: AgentInstance;
}

type Person = StoredTerminal["answers"][number]["by"];

export class TerminalHost implements FoundryTerminals {
  private readonly store: TerminalStore;
  private readonly served = new Map<string, Served>();
  /** Told of the versions that runs store. */
  private readonly listeners = new Set<(terminal: StoredTerminal) => void>();
  /** The agent of each run that changed a terminal and is still going. */
  private readonly touched = new Map<string, string>();

  constructor(private readonly options: TerminalHostOptions) {
    this.store = {
      ...terminalStoreOf(options.data),
      watch: (listener) => {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
      },
    };
  }

  // ─── For the application ───────────────────────────────────────────────────

  async list({ agentId, conversationId, status }: FoundryTerminalFilter = {}): Promise<ReadonlyArray<FoundryTerminal>> {
    const [listed, agents] = await Promise.all([
      this.store.list({ ...(agentId ? { agent: agentId } : {}), ...(status ? { status } : {}) }),
      Effect.runPromise(this.options.data.listAgents()),
    ]);
    const instances = new Map(agents.map((agent) => [agent.id, agent]));
    const now = Date.now();
    const terminals = await Promise.all(listed
      .filter((terminal) => conversationId === undefined || placeOf(terminal)?.conversationId === conversationId)
      // Time runs out by itself, so the ones it ran out for are put away before they are given.
      .map((terminal) => terminal.status === "open" && Date.parse(terminal.expires_at) <= now ? this.serve(terminal.agent).terminals.get(terminal.id) : terminal));
    return terminals.flatMap((terminal) => {
      const agent = terminal && instances.get(terminal.agent);
      return agent && (status === undefined || terminal.status === status) ? foundryTerminal(this.options.application, terminal, agent) ?? [] : [];
    }).sort((left, right) => right.created_at.localeCompare(left.created_at));
  }

  async get(id: string): Promise<FoundryTerminal | undefined> {
    const served = await this.serving(id);
    return served && this.view(served, await served.terminals.get(id));
  }

  async find(token: string): Promise<{ readonly terminal: FoundryTerminal; readonly url: string } | undefined> {
    const agentId = await agentOf(this.store, token);
    const served = agentId === undefined ? undefined : await this.of(agentId);
    const terminal = served && this.view(served, (await served.terminals.find(token))?.terminal);
    return terminal && { terminal, url: terminal.url };
  }

  async read(id: string, reader: TerminalReader): Promise<TerminalObject> {
    return (await this.known(id)).terminals.read(id, reader);
  }

  async act(id: string, request: ActRequest, reader: TerminalReader): Promise<ActReply> {
    return (await this.known(id)).terminals.act(id, request, reader);
  }

  watch(terminal: Pick<StoredTerminal, "id" | "revision">, listener: (terminal: StoredTerminal) => void): () => void {
    let stop: (() => void) | undefined;
    let stopped = false;
    this.known(terminal.id).then((served) => {
      if (stopped) return;
      stop = served.terminals.watch(terminal, (now) => {
        const view = this.view(served, now);
        if (view) listener(view);
      });
    }).catch((error: unknown) => { this.failed(error, `watching the terminal ${terminal.id}`); });
    return () => {
      stopped = true;
      stop?.();
    };
  }

  async keepFile(id: string, file: StoredFile, reader: TerminalReader): Promise<{ readonly file: string } | { readonly problem: string }> {
    return (await this.known(id)).terminals.keepFile(id, file, reader);
  }

  async readFile(id: string, file: string): Promise<StoredFile | null> {
    return (await this.known(id)).terminals.readFile(id, file);
  }

  async close(id: string): Promise<boolean> {
    return await (await this.serving(id))?.terminals.close(id) ?? false;
  }

  async withdraw(id: string): Promise<boolean> {
    return await (await this.serving(id))?.terminals.withdraw(id) ?? false;
  }

  // ─── For the runtime ───────────────────────────────────────────────────────

  /** What the agent's open terminals would lose if a cache had this design, in sentences. */
  checkDesign(agentId: string, design: Parameters<AgentTerminals["checkDesign"]>[0]): Promise<ReadonlyArray<string>> {
    return this.serve(agentId).terminals.checkDesign(design);
  }

  /** Records of an agent changed, so its open terminals read them again. */
  show(agentId: string, cache: string): void {
    for (const refresh of this.serve(agentId).refresh) refresh({ cache });
  }

  /** A run opened or changed a terminal, so whoever has it open here sees that now. */
  async changed({ id, agentId }: FoundryTerminalChanged, runId: string): Promise<void> {
    this.touched.set(runId, agentId);
    if (!this.listeners.size) return;
    const terminal = await this.store.get(id);
    if (terminal) for (const listener of [...this.listeners]) listener(terminal);
  }

  /** A run has ended. What it left undone on its agent's terminals is for this process now. */
  async settled(runId: string): Promise<void> {
    const agentId = this.touched.get(runId);
    this.touched.delete(runId);
    if (agentId !== undefined) await this.serve(agentId).terminals.resume();
  }

  /** The run that made the calls of this terminal is gone. */
  async giveUpCalls(id: string): Promise<void> {
    await (await this.serving(id))?.terminals.giveUpCalls(id);
  }

  /** Go on with what an earlier process left: taps, and answers nobody was told of. */
  async resume(): Promise<void> {
    for (const agentId of await agentsWithWork(this.store)) await this.serve(agentId).terminals.resume();
  }

  /** The agent is gone, and its terminals with it. */
  forget(agentId: string): void {
    this.served.get(agentId)?.terminals.stop();
    this.served.delete(agentId);
  }

  stop(): void {
    for (const { terminals } of this.served.values()) terminals.stop();
  }

  /** Resolves when nothing is going on in the background. */
  async idle(): Promise<void> {
    await Promise.all([...this.served.values()].map(({ terminals }) => terminals.idle()));
  }

  /** Resolves when the agent has been told all there is to tell it of its terminals now. */
  async told(agentId: string): Promise<void> {
    await this.served.get(agentId)?.terminals.idle();
  }

  // ─── The terminals of one agent ────────────────────────────────────────────

  private async known(id: string): Promise<Served> {
    const served = await this.serving(id);
    if (!served) throw new UnknownTerminalError(id);
    return served;
  }

  /** The terminals this one is among. */
  private async serving(id: string): Promise<Served | undefined> {
    const terminal = await this.store.get(id);
    return terminal ? this.of(terminal.agent) : undefined;
  }

  /** The terminals of an agent, shown under the name it has now. */
  private async of(agentId: string): Promise<Served | undefined> {
    const agent = await Effect.runPromise(this.options.data.getAgent(agentId));
    if (!agent) return undefined;
    const served = this.serve(agentId);
    served.agent = agent;
    return served;
  }

  /**
   * An agent's terminals stay served whatever its definition says by now,
   * because people still have their links.
   */
  private serve(agentId: string): Served {
    const before = this.served.get(agentId);
    if (before) return before;
    const { application, caches, report, saveInVault } = this.options;
    const { keepSecret } = application.terminals;
    const about = (terminal: StoredTerminal) => {
      const { definitionId: agent, conversationId } = placeOf(terminal) ?? {};
      return { ...(agent ? { agent } : {}), data: { id: terminal.id, agentId, ...(conversationId ? { conversationId } : {}) } };
    };
    const refresh: Served["refresh"] = new Set();
    const watch: TerminalCaches["watch"] = (listener) => {
      refresh.add(listener);
      return () => { refresh.delete(listener); };
    };
    const served: Served = {
      refresh,
      terminals: createTerminals({
        ...terminalsConfig(application.terminals),
        // Whoever acts has had the agent read before.
        ...(keepSecret ? { keepSecret: (value, { terminal, key, ...typed }) => keepSecret(value, {
          ...typed, key, terminal: this.view(served, terminal)!, saveInVault: (item) => saveInVault(served.agent!, value, key, item),
        }) } : {}),
        store: this.store,
        agent: agentId,
        get shownAs() { return served.agent ? shownAs(application, served.agent) : {}; },
        ...(caches ? { caches: { ...caches(agentId), watch } } : {}),
        actions: { has: () => true, handOver: (terminal) => this.handOver(terminal) },
        wake: (terminal, note) => this.tell(terminal, { about: "answered", deliveryId: "answered", note }, terminal.answers.map(({ by }) => by)),
        tell: (terminal, { note, raised }) => this.tell(terminal, { about: "raised", deliveryId: `raised:${raised.at(-1)!.at}`, note }, raised.map(({ by }) => by)),
        changed: (terminal) => {
          const { data, ...rest } = about(terminal);
          report({ type: "terminal.changed", ...rest, data: { ...data, revision: terminal.revision, status: terminal.status } });
        },
        answered: ({ terminal, answer: { tab, button, via, by }, line }) => {
          const { data, ...rest } = about(terminal);
          report({ type: "terminal.answered", ...rest, data: { ...data, tab, button, via, outside: by.outside, ...(line ? { line } : {}) } });
        },
        failed: (error, doing) => { this.failed(error, doing, agentId); },
      }),
    };
    this.served.set(agentId, served);
    return served;
  }

  private view({ agent }: Served, terminal: StoredTerminal | undefined): FoundryTerminal | undefined {
    return agent && terminal && foundryTerminal(this.options.application, terminal, agent);
  }

  // ─── Telling the conversation ──────────────────────────────────────────────

  /** Buttons were pressed while other tabs still wait for an answer. Nothing else says so to a run that can make their calls. */
  private async handOver(terminal: StoredTerminal): Promise<void> {
    for (const { tab, label, action, by } of terminal.answers) {
      if (action?.state !== "pending" && action?.state !== "running") continue;
      await this.tell(terminal, { about: "call", deliveryId: `call:${tab}`, note: `The button "${label}" of the terminal ${terminal.id} was pressed, and what it does is being done.` }, [by]);
    }
  }

  private async tell(terminal: StoredTerminal, { deliveryId, ...told }: Pick<FoundryTerminalDelivery, "about" | "deliveryId" | "note">, people: ReadonlyArray<Person>): Promise<void> {
    const place = placeOf(terminal);
    const { id, name } = people.at(-1) ?? {};
    const delivered = place && await this.options.deliver(place.conversationId, {
      kind: "terminal",
      ...told,
      terminalId: terminal.id,
      deliveryId: `terminal:${terminal.id}:${deliveryId}`,
      ...(id || name ? { by: { ...(id ? { id } : {}), ...(name ? { name } : {}) } } : {}),
      chain: [chainLink.tap(terminal.id)],
      // One person from outside is enough: what they said is in the same note.
      ...(people.some(({ outside }) => outside) ? { outside: true } : {}),
    });
    if (!delivered) {
      this.options.report({ type: "terminal.undeliverable", ...(place ? { agent: place.definitionId } : {}), data: { id: terminal.id, agentId: terminal.agent, about: told.about, ...(place ? { conversationId: place.conversationId } : {}) } });
    }
  }

  private failed(error: unknown, doing: string, agentId?: string): void {
    this.options.report({ type: "terminal.failed", data: { doing, error: error instanceof Error ? error.message : String(error), ...(agentId ? { agentId } : {}) } });
  }
}
