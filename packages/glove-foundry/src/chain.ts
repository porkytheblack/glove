/**
 * What led to a piece of work: the tap, outside event, schedule or turn that
 * began it, and each playbook and agent run since. Everything a run starts
 * carries the chain of the run on, and so does every change it makes to a
 * cache. A playbook never runs twice in one chain, so a change can't set
 * itself off again, not even through another agent. And what a person allowed
 * their agent for good covers only work that nobody else had a part in.
 */
import { createHash } from "node:crypto";
import { extendChain } from "glove-caches";
import type { FoundryRequest } from "./primitives.js";

export type FoundryChain = ReadonlyArray<string>;

/** What a piece of work carries on to whatever it starts. */
export interface FoundryCause {
  readonly chain?: FoundryChain;
  /** Somebody other than the person the agent works for had a part in it. */
  readonly outside?: true;
}

/**
 * Internal. A run says what has led to it, a {@link FoundryCause}, whenever
 * that changes: when something it is told becomes part of it. The runtime
 * starts what the run asks for, so it has to know.
 */
export const FOUNDRY_RUN_CAUSE_EVENT = "foundry.run.cause";

/** How many links are kept, besides the first one, the first from outside and every playbook. */
const MOST_LINKS = 50;
/** How many characters of an id a link has. What arrives from outside brings its own ids, of any length. */
const MOST_OF_AN_ID = 200;
/** How many runs are remembered by what they said. */
const MOST_RUNS = 1_000;

/** An id as a link has it: a long one is cut, and ends in what tells it from others that begin the same. */
function brief(id: string): string {
  if (id.length <= MOST_OF_AN_ID) return id;
  const digest = createHash("sha256").update(id).digest("base64url").slice(0, 22);
  return `${id.slice(0, MOST_OF_AN_ID - digest.length - 1).replace(/[\uD800-\uDBFF]$/, "")}~${digest}`;
}

export const chainLink = {
  tap: (terminalId: string) => `tap:${terminalId}`,
  /** Something from outside. `from` is the route it arrived on, or what brought it. */
  event: (from: string, eventId: string) => `event:${brief(from)}:${brief(eventId)}`,
  /** What the person the agent works for sent by a route themself. */
  owner: (route: string, eventId: string) => `owner:${brief(route)}:${brief(eventId)}`,
  schedule: (occurrenceId: string) => `schedule:${occurrenceId}`,
  playbook: (agentId: string, playbook: { readonly id: string; readonly playbookName?: string }) => `playbook:${brief(agentId)}:${brief(playbook.playbookName ?? playbook.id)}`,
};

const fromOutside = (link: string): boolean => link.startsWith("event:");
const ofPlaybook = (link: string): boolean => link.startsWith("playbook:");

/** One chain of several, for work with more than one beginning. */
export function joinChains(...chains: ReadonlyArray<FoundryChain | undefined>): FoundryChain {
  const links = [...new Set(chains.flatMap((chain) => chain ?? []))];
  const recent = links.length - MOST_LINKS;
  return recent <= 0 ? links : essence(links, (index) => index >= recent);
}

/** How a chain began, whether anything came in from outside, which playbooks ran, and what else is asked for. */
function essence(chain: FoundryChain, more: (index: number) => boolean = () => false): FoundryChain {
  const outside = chain.findIndex(fromOutside);
  return chain.filter((link, index) => index === 0 || index === outside || ofPlaybook(link) || more(index));
}

/**
 * As much of a chain as goes with something that waits for a person: enough to
 * go on from when they have answered. Where there is room for only so many
 * characters of JSON, the playbooks that ran first are left out.
 */
export function chainToKeep(chain: FoundryChain = [], longest = Infinity): FoundryChain {
  const kept = [...essence(chain)];
  for (let first; JSON.stringify(kept).length > longest && (first = kept.findIndex(ofPlaybook)) >= 0;) kept.splice(first, 1);
  return kept;
}

/**
 * What a schedule keeps of the work it was set up in: that something from
 * outside had a part in it, if so. Each of its runs begins a chain of its
 * own, so that the same playbooks may run again.
 */
export function chainOfSchedule(chain: FoundryChain = []): FoundryChain {
  return chain.filter(fromOutside).slice(0, 1);
}

/** The chain with this playbook at its end. Undefined when it ran in this chain before, and must not run again. */
export function chainWithPlaybook(chain: FoundryChain, agentId: string, playbook: { readonly id: string; readonly playbookName?: string }): FoundryChain | undefined {
  return extendChain(chain, chainLink.playbook(agentId, playbook));
}

/** The chain of everything a run does. It is the first link itself when nothing led to it. */
export function chainOfRun({ chain, source }: Pick<FoundryRequest, "chain" | "source">, runId: string): FoundryChain {
  if (chain?.length) return joinChains(chain, [`run:${runId}`]);
  return [source?.kind === "activation" ? chainLink.schedule(source.occurrenceId ?? source.id ?? runId) : `turn:${runId}`];
}

/** Whether something from outside is among what led here: an event, or word from somebody else or their agent. */
export function beganOutside(chain: FoundryChain = []): boolean {
  return chain.some(fromOutside);
}

/** Whether what came in by a route is the word of the person the agent works for, and of nobody else. */
export function sentByOwner(chain: FoundryChain = []): boolean {
  return chain.some((link) => link.startsWith("owner:")) && !beganOutside(chain);
}

/** Several causes as one: work that a few deliveries started together. */
export function joinCauses(causes: ReadonlyArray<FoundryCause>): FoundryCause {
  const chain = joinChains(...causes.map((cause) => cause.chain));
  return { ...(chain.length ? { chain } : {}), ...(causes.some((cause) => cause.outside) ? { outside: true } : {}) };
}

/** What led to a request, for the delivery it becomes. */
export function causeOfRequest({ chain, source }: Pick<FoundryRequest, "chain" | "source">): FoundryCause {
  return { ...(chain?.length ? { chain } : {}), ...(source?.outside ? { outside: true } : {}) };
}

/** The cause of everything a run does, as its request has it. */
export function causeOfRun(request: Pick<FoundryRequest, "chain" | "source">, runId: string): FoundryCause {
  return { ...causeOfRequest(request), chain: chainOfRun(request, runId) };
}

/** The request, carrying a cause on. */
export function carrying(request: FoundryRequest, { chain, outside }: FoundryCause): FoundryRequest {
  return {
    ...request,
    ...(chain?.length ? { chain } : {}),
    ...(outside ? { source: { ...(request.source ?? { kind: "direct" }), outside } } : {}),
  };
}

export function sameCause(one: FoundryCause, other: FoundryCause): boolean {
  const [links, others] = [one.chain ?? [], other.chain ?? []];
  return one.outside === other.outside && links.length === others.length && links.every((link, index) => link === others[index]);
}

/** What led to each run: as its request has it, or as the run said since. */
export class RunCauses {
  private readonly said = new Map<string, FoundryCause>();

  constructor(private readonly requestOf: (runId: string) => Promise<Pick<FoundryRequest, "chain" | "source"> | undefined>) {}

  /** Take what a run reported with {@link FOUNDRY_RUN_CAUSE_EVENT}. */
  hear(runId: string, reported: unknown): void {
    const { chain, outside } = (reported ?? {}) as { readonly chain?: unknown; readonly outside?: unknown };
    if (!Array.isArray(chain) || !chain.every((link) => typeof link === "string")) return;
    this.said.delete(runId);
    this.said.set(runId, { chain, ...(outside === true ? { outside } : {}) });
    if (this.said.size > MOST_RUNS) this.said.delete(this.said.keys().next().value!);
  }

  /** The cause of everything this run starts. */
  async of(runId: string): Promise<FoundryCause> {
    return this.said.get(runId) ?? causeOfRun(await this.requestOf(runId) ?? {}, runId);
  }
}
