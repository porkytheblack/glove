/**
 * Terminals in Foundry: screens an agent describes as plain data, and people
 * answer from a link. `glove-terminals` holds what a terminal is and does.
 * This is what an application and a definition say about them, and the store
 * that runs and the runtime share: a run opens a terminal, and long after its
 * process has gone the runtime takes the answer.
 */
import { Effect } from "effect";
import type { StoredTerminal, TerminalBackend, TerminalStatus, TerminalStore, TerminalTemplate, TerminalToolOptions, TerminalsConfig, TypedSecret } from "glove-terminals";
import type { FoundryApplicationOptions } from "./application.js";
import { ownerOf } from "./owners.js";
import { MemoryFoundryDataAdapter, type AgentInstance, type FoundryDataAdapter } from "./primitives.js";

/** `terminals` on an application: where links lead, and what terminals have to work with. */
export interface FoundryApplicationTerminals
  extends Pick<TerminalsConfig, "savedTemplates" | "files" | "icons" | "pictures" | "backgrounds" | "describeAction" | "maxBytes"> {
  /**
   * The address of a terminal: a page of your app, served with
   * `createTerminalHandler` of `glove-foundry/terminals`. Whoever has the
   * address can open it, so it has to hold `terminal.token`.
   */
  readonly url: (terminal: StoredTerminal) => string;
  /**
   * Keep what somebody typed into a `secret` input, and return a reference to
   * it, which is all the agent ever has. `about.saveInVault` puts it into the
   * vault of whoever the agent works for. Without this, a document that asks
   * for a secret is refused.
   */
  readonly keepSecret?: (value: string, about: FoundryTypedSecret) => Promise<string>;
}

/** A secret that somebody typed on a terminal: where, and who it was. */
export interface FoundryTypedSecret extends TypedSecret {
  readonly terminal: FoundryTerminal;
  readonly saveInVault: (item: FoundryVaultedSecret) => Promise<string>;
}

/** What a secret is called in the vault, and where the agent can use it: at these sites, and in these tools of yours. */
export interface FoundryVaultedSecret {
  readonly title: string;
  readonly origins?: ReadonlyArray<string>;
  readonly tools?: ReadonlyArray<string>;
}

/** An application that has terminals. */
export type TerminalsApplication = Pick<FoundryApplicationOptions, "owner" | "shownAs"> & { readonly terminals: FoundryApplicationTerminals };

/** `terminals` on an agent definition, when it is more than `true`. */
export interface FoundryTerminalsOptions extends Pick<TerminalToolOptions, "inReplies" | "prime" | "speaker"> {
  /** Terminals you designed. Each one is a tool of its own that takes its data. */
  readonly templates?: ReadonlyArray<TerminalTemplate>;
  /**
   * Which of its terminals the agent reaches with its tools: all of them, or
   * only those opened in the conversation it is in. Choose `conversation` when
   * one instance talks with several people. Default `agent`.
   */
  readonly scope?: "agent" | "conversation";
}

/** A terminal as an application gets it. `agent` is the id of the instance that opened it. */
export interface FoundryTerminal extends StoredTerminal {
  readonly url: string;
  /** Who the agent works for, as `owner` of the application says. Your link handler holds it against whoever opened the link. */
  readonly ownerId: string;
  readonly definitionId: string;
  readonly conversationId: string;
  readonly workspaceId: string;
}

export interface FoundryTerminalFilter {
  readonly agentId?: string;
  readonly conversationId?: string;
  readonly status?: TerminalStatus;
}

/**
 * The terminals of every agent, for the application: what `runtime.terminals`
 * is, and what a client has as `client.terminals`. The rest of it is what
 * `createTerminalHandler` serves links with.
 */
export interface FoundryTerminals extends TerminalBackend {
  /** Newest first. */
  list(filter?: FoundryTerminalFilter): Promise<ReadonlyArray<FoundryTerminal>>;
  get(id: string): Promise<FoundryTerminal | undefined>;
  find(token: string): Promise<{ readonly terminal: FoundryTerminal; readonly url: string } | undefined>;
  /** Close one that needs no answer any more. The agent isn't told. False when it had ended already. */
  close(id: string): Promise<boolean>;
  /** Take its link away: nobody opens it by its address again. False when there is no such terminal. */
  withdraw(id: string): Promise<boolean>;
}

/** The conversation a terminal belongs to, kept with it. That conversation hears of its answer. */
export interface TerminalPlace {
  readonly definitionId: string;
  readonly conversationId: string;
  readonly workspaceId: string;
  /** The run that opened it. */
  readonly runId?: string;
}

export function placeOf({ meta }: Pick<StoredTerminal, "meta">): TerminalPlace | undefined {
  const { definitionId, conversationId, workspaceId } = meta ?? {};
  return typeof definitionId === "string" && typeof conversationId === "string" && typeof workspaceId === "string"
    ? { definitionId, conversationId, workspaceId }
    : undefined;
}

/** What a run and the runtime both give `createTerminals`. */
export function terminalsConfig({ url, keepSecret: _keepSecret, ...config }: FoundryApplicationTerminals): Omit<FoundryApplicationTerminals, "url" | "keepSecret"> & Pick<TerminalsConfig, "link"> {
  return { ...config, link: url };
}

/** A terminal for the application: with whose it is and where it leads, and without what only its host keeps. */
export function foundryTerminal(application: TerminalsApplication, terminal: StoredTerminal, agent: AgentInstance): FoundryTerminal | undefined {
  const place = placeOf(terminal);
  if (!place) return undefined;
  const { claim: _claim, ...kept } = terminal;
  return { ...kept, requests: {}, url: application.terminals.url(terminal), ownerId: ownerOf(application, agent), ...place };
}

/** What a definition asks for. Undefined when it has no terminals. */
export function terminalsOptions(terminals: boolean | FoundryTerminalsOptions | undefined): FoundryTerminalsOptions | undefined {
  return terminals === true ? {} : terminals || undefined;
}

/** An agent that has terminals needs an application that says where they lead. */
export function assertHasTerminals(application: Pick<FoundryApplicationOptions, "terminals">, route: string): void {
  if (!application.terminals) {
    throw new Error(`Foundry agent "${route}" has terminals, and the application doesn't say where their links lead. Add terminals: { url } to defineApplication, beside a data adapter that every process shares.`);
  }
}

const STORED = ["claimTerminal", "getTerminal", "listTerminals", "replaceTerminal"] as const;
const DELIVERED = ["claimEvent", "putEvent", "listEvents"] as const;

type With<Methods extends keyof FoundryDataAdapter> = FoundryDataAdapter & Required<Pick<FoundryDataAdapter, Methods>>;

function missing(data: FoundryDataAdapter, methods: ReadonlyArray<keyof FoundryDataAdapter>): string {
  return methods.filter((method) => data[method] === undefined).join(", ");
}

/** The terminals of a data adapter, as `glove-terminals` works with them. */
export function terminalStoreOf(adapter: FoundryDataAdapter): TerminalStore {
  const lacks = missing(adapter, STORED);
  if (lacks) throw new Error(`The data adapter "${adapter.identifier}" can't keep terminals: it has no ${lacks}. FileFoundryDataAdapter has them.`);
  const data = adapter as With<typeof STORED[number]>;
  return {
    identifier: data.identifier,
    create: (terminal) => Effect.runPromise(data.claimTerminal(terminal)),
    get: (id) => Effect.runPromise(data.getTerminal(id)),
    list: async (filter) => [...await Effect.runPromise(data.listTerminals(filter))],
    replace: (terminal, revision) => Effect.runPromise(data.replaceTerminal(terminal, revision)),
  };
}

/** Say at once what would only show when somebody opens a link. */
export function assertApplicationTerminals({ terminals, data }: Pick<FoundryApplicationOptions, "terminals" | "data">): void {
  if (!terminals) return;
  if (typeof terminals.url !== "function") throw new Error("An application with terminals must say where their links lead: terminals.url(terminal).");
  if (!data || data instanceof MemoryFoundryDataAdapter) {
    throw new Error("Terminals need a data adapter that every process reads and writes, such as FileFoundryDataAdapter. Each run is a process of its own, so what one keeps in memory no other one sees.");
  }
  terminalStoreOf(data);
  const lacks = missing(data, DELIVERED);
  if (lacks) throw new Error(`The data adapter "${data.identifier}" can't tell an agent of an answer: it has no ${lacks}.`);
}
