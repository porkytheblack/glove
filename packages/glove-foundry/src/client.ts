import type { AgentEvent, ToolCallLedgerEntry, ToolCallLedgerQuery } from "glove-core";
import type { FoundryReport, SpawnChildOptions } from "./multiplayer.js";
import type { FoundryEventTarget, FoundryEventPolicy, FoundryMessageOptions } from "./event-delivery.js";
import type { AgentMessageReceipt } from "./durable-subagents.js";
import type { FoundryRuntime } from "./runtime.js";
import type { FoundryScheduleOccurrence, FoundryScheduleOccurrenceFilter } from "./schedule-occurrences.js";
import type {
  AnyFoundryAgent,
  FoundryRouteMap,
} from "./definition.js";
import type { FoundryRunsIn } from "./config.js";
import type { FoundryManifest } from "./discovery.js";
import type {
  AccountSummary,
  AgentBinding,
  Route,
  RunGrant,
} from "./domain.js";
import type { ResolveGrantRequest } from "./grants.js";
import type { FoundryApplicationManifest } from "./manifest.js";
import type { FoundryEvent } from "./observability.js";
import type {
  FoundryConversationTranscript,
  FoundryFactory,
  FoundryRun,
  FoundrySteerResult,
} from "./runtime.js";
import type {
  AgentInstallation,
  FoundryCapabilityManifest,
} from "./capabilities.js";
import type { FoundryNativeManifest } from "./surfaces.js";
import type {
  AgentInstance,
  Conversation,
  CreateAgentInstanceOptions,
  UpdateAgentInstanceOptions,
  CreateConversationOptions,
  UpdateConversationOptions,
  FoundryRequest,
  FoundrySendOptions,
  FoundryMessageInput,
  FoundryResult,
  FoundryTask,
  FoundryActivationRecord,
  EnvironmentValue,
  SharedInboxItem,
  WorkspaceEntry,
} from "./primitives.js";
import type { AgentPlaybook } from "./playbook.js";
import type { PlaybookSubscription } from "./subscription.js";
import type { ApplicationConnectionState } from "./connection.js";
import type {
  FoundryApproval,
  FoundryApprovalDecision,
  FoundryApprovalStatus,
} from "./approval.js";
import type { FoundryMeshMessage, FoundryMeshThread, FoundryMeshThreadStatus } from "./mesh.js";
import type { FoundryCaches } from "./caches.js";
import { cachesOver } from "./cache-client.js";
import { posted, readResponse } from "./client-io.js";
import type { FoundryFactoryUpload } from "./factories/added.js";
import type { FoundryRegistryListing } from "./factories/registries.js";
import { FactoryError, type FactoryProblem } from "./factories/problems.js";
import { terminalsOver } from "./terminal-client.js";
import type { FoundryTerminals } from "./terminals.js";
import type { OwnerAccess } from "glove-vault";
import { createVaultClient } from "glove-vault/http";

export interface FoundryClientOptions {
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
  /** Resolve secret-bearing request headers outside Foundry data and state. */
  authorization?: FoundryClientAuthorizationAdapter;
}

export interface FoundryClientAuthorizationAdapter {
  readonly identifier: string;
  readonly headers: (request: {
    readonly url: string;
    readonly method: string;
  }) => HeadersInit | Promise<HeadersInit>;
}

export interface WaitOptions {
  pollMs?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface FoundrySteerHandleResult<TOutput = unknown> {
  readonly fromRunId: string;
  readonly interrupted: boolean;
  readonly run: FoundryRunHandle<TOutput>;
}

export interface FoundryHealth {
  readonly ok: boolean;
  readonly execution: boolean;
  readonly environment: boolean;
  readonly activations: boolean;
  readonly agents: number;
  readonly capabilities: number;
  readonly surfaces: number;
  /** Where runs execute. */
  readonly runs: FoundryRunsIn;
  /** How many errors nobody caught, outside of runs, since the server started, and when the last one was. */
  readonly uncaughtErrors: { readonly count: number; readonly lastAt?: string };
}

function routePath(route: string): string {
  return route.split("/").map(encodeURIComponent).join("/");
}

export class FoundryRunHandle<TOutput> {
  readonly id: string;
  readonly initial: FoundryRun<TOutput>;
  private readonly client: FoundryClient<FoundryRouteMap>;

  constructor(
    id: string,
    initial: FoundryRun<TOutput>,
    client: FoundryClient<FoundryRouteMap>,
  ) {
    this.id = id;
    this.initial = initial;
    this.client = client;
  }

  get(): Promise<FoundryRun<TOutput>> {
    return this.client.getRun<TOutput>(this.id);
  }

  cancel(): Promise<boolean> {
    return this.client.cancelRun(this.id);
  }

  async steer(
    message: FoundryMessageInput,
    options?: Pick<FoundrySendOptions, "sender">,
  ): Promise<FoundrySteerHandleResult<TOutput>> {
    const result = await this.client.steerRun<TOutput>(this.id, message, options);
    return {
      fromRunId: result.fromRunId,
      interrupted: result.interrupted,
      run: new FoundryRunHandle(result.run.id, result.run, this.client),
    };
  }

  events(): Promise<FoundryEvent[]> {
    return this.client.getEvents({ runId: this.id });
  }

  async wait(options: WaitOptions = {}): Promise<FoundryRun<TOutput>> {
    const pollMs = options.pollMs ?? 150;
    const timeoutMs = options.timeoutMs ?? 60_000;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (options.signal?.aborted) {
        throw new Error("Waiting for Foundry run was aborted.");
      }
      const run = await this.get();
      if (
        run.status === "completed" ||
        run.status === "failed" ||
        run.status === "cancelled"
      ) {
        return run;
      }
      await new Promise<void>((resolve, reject) => {
        const onAbort = (): void => {
          clearTimeout(timer);
          reject(new Error("Waiting for Foundry run was aborted."));
        };
        const timer = setTimeout(() => {
          options.signal?.removeEventListener("abort", onAbort);
          resolve();
        }, pollMs);
        options.signal?.addEventListener("abort", onAbort, { once: true });
      });
    }
    throw new Error(`Timed out waiting for Foundry run "${this.id}".`);
  }
}

export class FoundryClient<TRoutes extends FoundryRouteMap> {
  private readonly baseUrl: string;
  private readonly fetcher: typeof globalThis.fetch;
  /** The terminals of every agent. `createTerminalHandler` of `glove-foundry/terminals` serves their links with this. */
  readonly terminals: FoundryTerminals;
  /** The caches of every agent. */
  readonly caches: FoundryCaches;

  constructor(options: FoundryClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? "http://127.0.0.1:4141").replace(
      /\/$/,
      "",
    );
    const fetcher = options.fetch ?? globalThis.fetch;
    this.fetcher = options.authorization
      ? async (input, init = {}) => {
          const url = typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
          const method = init.method ?? (input instanceof Request ? input.method : "GET");
          const headers = new Headers(input instanceof Request ? input.headers : undefined);
          new Headers(init.headers).forEach((value, key) => headers.set(key, value));
          const authorized = new Headers(await options.authorization!.headers({ url, method }));
          authorized.forEach((value, key) => headers.set(key, value));
          return fetcher(input, { ...init, headers });
        }
      : fetcher;
    const send = (path: string, init?: RequestInit) => this.fetcher(`${this.baseUrl}${path}`, init);
    this.terminals = terminalsOver(send);
    this.caches = cachesOver(send);
  }

  /**
   * The vault of one person: what they saved, what their agents ask for, and
   * their answers. `owner` is who `owner` on the application says an agent
   * works for. Whoever uses this can act as that person, so the runtime serves
   * it only when the application has `requestAuthorization`.
   */
  vault(owner: string): OwnerAccess {
    return createVaultClient({ url: `${this.baseUrl}/api/vaults/${encodeURIComponent(owner)}`, fetch: (url, init) => this.fetcher(url, init) });
  }

  /** The factories that there are, the registries that they can point to, and whether they can be added while Foundry runs. */
  async factories(): Promise<{ readonly factories: ReadonlyArray<FoundryFactory>; readonly registries: ReadonlyArray<FoundryRegistryListing>; readonly adds: false | "texts" | "code" }> {
    return readResponse(await this.fetcher(`${this.baseUrl}/api/factories`));
  }

  /**
   * Add a factory while Foundry runs, or replace one that was added before.
   * When something is wrong with it, this throws a `FactoryError` with all of
   * it, and everything stays as it was.
   */
  addFactory(upload: FoundryFactoryUpload): Promise<FoundryFactory> {
    return this.putFactory(upload);
  }

  /** Check a factory as `addFactory` does, with the registries that are there, and change nothing. */
  checkFactory(upload: FoundryFactoryUpload): Promise<FoundryFactory> {
    return this.putFactory(upload, "?check=true");
  }

  private async putFactory({ name, ...upload }: FoundryFactoryUpload, query = ""): Promise<FoundryFactory> {
    const response = await this.fetcher(`${this.baseUrl}/api/factories/${encodeURIComponent(name)}${query}`, { ...posted(upload), method: "PUT" });
    if (response.status !== 422) return readResponse(response);
    const { file, problems } = await response.json() as { readonly file: string; readonly problems: ReadonlyArray<FactoryProblem> };
    throw new FactoryError(file, problems);
  }

  /** Remove a factory that was added while Foundry ran. The agents that it made rest until one with its name is there again. */
  async removeFactory(name: string): Promise<void> {
    await readResponse(await this.fetcher(`${this.baseUrl}/api/factories/${encodeURIComponent(name)}`, { method: "DELETE" }));
  }

  /** Resolves with `ok: false` when a subsystem is down (the server answers 503). */
  async health(): Promise<FoundryHealth> {
    const response = await this.fetcher(`${this.baseUrl}/health`);
    if (response.status === 503) return (await response.json()) as FoundryHealth;
    return readResponse(response);
  }

  agent<TRoute extends Extract<keyof TRoutes, string>>(route: TRoute): {
    create(options?: CreateAgentInstanceOptions): Promise<AgentInstance>;
    request(
      request: FoundryRequest,
    ): Promise<FoundryRunHandle<FoundryResult>>;
  } {
    return {
      create: (options) => this.createAgent(route, options),
      request: async (request) => {
        const response = await this.fetcher(
          `${this.baseUrl}/api/agents/${routePath(route)}/runs`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(request),
          },
        );
        const run = await readResponse<FoundryRun<FoundryResult>>(response);
        return new FoundryRunHandle(run.id, run, this.asUntyped());
      },
    };
  }

  async createAgent(definitionId: string, options: CreateAgentInstanceOptions = {}): Promise<AgentInstance> {
    return readResponse(await this.fetcher(`${this.baseUrl}/api/agent-instances`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ definitionId, ...options }),
    }));
  }

  async emitEvent(target: FoundryEventTarget, event: AgentEvent, policy: FoundryEventPolicy = {}): Promise<AgentMessageReceipt> {
    return readResponse(await this.fetcher(`${this.baseUrl}/api/events`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ target, event, policy }),
    }));
  }

  async subagents(parentAgentId: string): Promise<ReadonlyArray<AgentInstance>> {
    return readResponse(await this.fetcher(`${this.baseUrl}/api/agent-instances/${encodeURIComponent(parentAgentId)}/subagents`));
  }

  subagent(parentAgentId: string, name: string) {
    const base = `${this.baseUrl}/api/agent-instances/${encodeURIComponent(parentAgentId)}/subagents/${encodeURIComponent(name)}`;
    const post = async <T>(suffix: string, body: unknown = {}): Promise<T> => readResponse(await this.fetcher(`${base}${suffix}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }));
    return {
      ensure: () => post<AgentInstance>(""),
      send: (message: string, delivery: FoundryMessageOptions = {}) => post<AgentMessageReceipt>("/messages", { message, delivery }),
      data: async (): Promise<Awaited<ReturnType<FoundryRuntime["subagentData"]>>> => readResponse(await this.fetcher(`${base}/data`)),
      archive: () => post<AgentInstance>("/archive"),
      resume: () => post<AgentInstance>("/resume"),
      purge: () => post<{ purged: true }>("/purge"),
    };
  }

  async agentInstances(definitionId?: string): Promise<ReadonlyArray<AgentInstance>> {
    const query = definitionId ? `?definition=${encodeURIComponent(definitionId)}` : "";
    return readResponse(await this.fetcher(`${this.baseUrl}/api/agent-instances${query}`));
  }

  async configureAgent(agentId: string, options: UpdateAgentInstanceOptions): Promise<AgentInstance> {
    return readResponse(await this.fetcher(`${this.baseUrl}/api/agent-instances/${encodeURIComponent(agentId)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(options),
    }));
  }

  async setAgentPlaybooks(agentId: string, playbooks: ReadonlyArray<AgentPlaybook>): Promise<AgentInstance> {
    return readResponse(await this.fetcher(`${this.baseUrl}/api/agent-instances/${encodeURIComponent(agentId)}/playbooks`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ playbooks }),
    }));
  }

  async createConversation(agentId: string, options: CreateConversationOptions = {}): Promise<Conversation> {
    return readResponse(await this.fetcher(`${this.baseUrl}/api/conversations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentId, ...options }),
    }));
  }

  async conversations(agentId: string): Promise<ReadonlyArray<Conversation>> {
    return readResponse(await this.fetcher(`${this.baseUrl}/api/conversations?agent=${encodeURIComponent(agentId)}`));
  }

  async updateConversation(
    agentId: string,
    conversationId: string,
    options: UpdateConversationOptions,
  ): Promise<Conversation> {
    return readResponse(await this.fetcher(
      `${this.baseUrl}/api/conversations/${encodeURIComponent(conversationId)}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentId, ...options }),
      },
    ));
  }

  async conversationTranscript(
    agentId: string,
    conversationId: string,
    options: { readonly offset?: number; readonly limit?: number } = {},
  ): Promise<FoundryConversationTranscript> {
    const query = new URLSearchParams({ agent: agentId });
    if (options.offset !== undefined) query.set("offset", String(options.offset));
    if (options.limit !== undefined) query.set("limit", String(options.limit));
    return readResponse(await this.fetcher(
      `${this.baseUrl}/api/conversations/${encodeURIComponent(conversationId)}/messages?${query}`,
    ));
  }

  async workspaceEntries(workspaceId: string): Promise<ReadonlyArray<WorkspaceEntry>> {
    return readResponse(await this.fetcher(`${this.baseUrl}/api/workspaces/${encodeURIComponent(workspaceId)}/entries`));
  }

  async putWorkspaceEntry(workspaceId: string, key: string, value: unknown): Promise<WorkspaceEntry> {
    return readResponse(await this.fetcher(`${this.baseUrl}/api/workspaces/${encodeURIComponent(workspaceId)}/entries`, {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, value }),
    }));
  }

  async sharedInbox(workspaceId: string): Promise<ReadonlyArray<SharedInboxItem>> {
    return readResponse(await this.fetcher(`${this.baseUrl}/api/workspaces/${encodeURIComponent(workspaceId)}/inbox`));
  }

  async postSharedInbox(workspaceId: string, input: { readonly topic: string; readonly payload?: unknown; readonly agentId?: string; readonly conversationId?: string }): Promise<SharedInboxItem> {
    return readResponse(await this.fetcher(`${this.baseUrl}/api/workspaces/${encodeURIComponent(workspaceId)}/inbox`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
    }));
  }

  async updateSharedInbox(workspaceId: string, itemId: string, status: SharedInboxItem["status"]): Promise<SharedInboxItem> {
    return readResponse(await this.fetcher(`${this.baseUrl}/api/workspaces/${encodeURIComponent(workspaceId)}/inbox/${encodeURIComponent(itemId)}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ status }),
    }));
  }

  async tasks(workspaceId: string): Promise<ReadonlyArray<FoundryTask>> {
    return readResponse(await this.fetcher(`${this.baseUrl}/api/workspaces/${encodeURIComponent(workspaceId)}/tasks`));
  }

  async createTask(workspaceId: string, input: { readonly title: string; readonly detail?: string; readonly agentId?: string; readonly conversationId?: string }): Promise<FoundryTask> {
    return readResponse(await this.fetcher(`${this.baseUrl}/api/workspaces/${encodeURIComponent(workspaceId)}/tasks`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
    }));
  }

  async updateTask(workspaceId: string, taskId: string, status: FoundryTask["status"]): Promise<FoundryTask> {
    return readResponse(await this.fetcher(`${this.baseUrl}/api/workspaces/${encodeURIComponent(workspaceId)}/tasks/${encodeURIComponent(taskId)}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ status }),
    }));
  }

  async dataEnvironment(workspaceId: string, scope?: { readonly agentId?: string; readonly conversationId?: string }): Promise<ReadonlyArray<EnvironmentValue>> {
    const query = new URLSearchParams();
    if (scope?.agentId) query.set("agent", scope.agentId);
    if (scope?.conversationId) query.set("conversation", scope.conversationId);
    return readResponse(await this.fetcher(`${this.baseUrl}/api/workspaces/${encodeURIComponent(workspaceId)}/environment${query.size ? `?${query}` : ""}`));
  }

  async dispatchInbound(input: {
    readonly routeId: string;
    readonly eventId: string;
    readonly threadKey: string;
    readonly conversationKey?: string;
    readonly conversationScope?: "route" | "agent";
    readonly raw: unknown;
  }): Promise<ReadonlyArray<FoundryRun>> {
    return readResponse(await this.fetcher(`${this.baseUrl}/api/transmissions/${encodeURIComponent(input.routeId)}/fire`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    }));
  }

  async playbookSubscriptions(
    workspaceId?: string,
  ): Promise<ReadonlyArray<PlaybookSubscription>> {
    const query = workspaceId ? `?workspace=${encodeURIComponent(workspaceId)}` : "";
    return readResponse(
      await this.fetcher(`${this.baseUrl}/api/playbook-subscriptions${query}`),
    );
  }

  async activations(
    workspaceId?: string,
  ): Promise<ReadonlyArray<FoundryActivationRecord>> {
    const query = workspaceId ? `?workspace=${encodeURIComponent(workspaceId)}` : "";
    return readResponse(
      await this.fetcher(`${this.baseUrl}/api/activations${query}`),
    );
  }

  /** Occurrences of schedules and sleeps: when each was meant for, the run that took it and how it ended. */
  async scheduleOccurrences(
    filter: FoundryScheduleOccurrenceFilter = {},
  ): Promise<ReadonlyArray<FoundryScheduleOccurrence>> {
    const query = new URLSearchParams();
    if (filter.activationId) query.set("activation", filter.activationId);
    if (filter.workspaceId) query.set("workspace", filter.workspaceId);
    if (filter.agentId) query.set("agent", filter.agentId);
    for (const status of typeof filter.status === "string" ? [filter.status] : filter.status ?? []) query.append("status", status);
    const suffix = query.size ? `?${query}` : "";
    return readResponse(
      await this.fetcher(`${this.baseUrl}/api/schedule-occurrences${suffix}`),
    );
  }

  async putPlaybookSubscription(
    subscription: PlaybookSubscription,
  ): Promise<PlaybookSubscription> {
    return readResponse(
      await this.fetcher(`${this.baseUrl}/api/playbook-subscriptions`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(subscription),
      }),
    );
  }

  async deletePlaybookSubscription(id: string): Promise<boolean> {
    const result = await readResponse<{ removed: boolean }>(
      await this.fetcher(
        `${this.baseUrl}/api/playbook-subscriptions/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      ),
    );
    return result.removed;
  }

  async applicationConnections(): Promise<ReadonlyArray<ApplicationConnectionState>> {
    return readResponse(await this.fetcher(`${this.baseUrl}/api/application-connections`));
  }

  async reconnectApplicationConnection(id: string): Promise<void> {
    await readResponse(
      await this.fetcher(
        `${this.baseUrl}/api/application-connections/${encodeURIComponent(id)}/reconnect`,
        { method: "POST" },
      ),
    );
  }

  async dispatchOutbound(input: {
    readonly routeId: string;
    readonly agentId: string;
    readonly runId: string;
    readonly payload: unknown;
  }): Promise<unknown> {
    return readResponse(await this.fetcher(`${this.baseUrl}/api/transmissions/${encodeURIComponent(input.routeId)}/deliver`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    }));
  }

  async send(
    agentId: string,
    conversationId: string,
    message: FoundryMessageInput,
    options: FoundrySendOptions = {},
  ): Promise<FoundryRunHandle<FoundryResult>> {
    const run = await readResponse<FoundryRun<FoundryResult>>(
      await this.fetcher(`${this.baseUrl}/api/conversations/${encodeURIComponent(conversationId)}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentId, message, ...options }),
      }),
    );
    return new FoundryRunHandle(run.id, run, this.asUntyped());
  }

  async getRun<TOutput = unknown>(runId: string): Promise<FoundryRun<TOutput>> {
    const response = await this.fetcher(
      `${this.baseUrl}/api/runs/${encodeURIComponent(runId)}`,
    );
    return readResponse<FoundryRun<TOutput>>(response);
  }

  async runs<TOutput = unknown>(route?: string): Promise<ReadonlyArray<FoundryRun<TOutput>>> {
    const query = route ? `?agent=${encodeURIComponent(route)}` : "";
    return readResponse(await this.fetcher(`${this.baseUrl}/api/runs${query}`));
  }

  async cancelRun(runId: string): Promise<boolean> {
    const response = await this.fetcher(
      `${this.baseUrl}/api/runs/${encodeURIComponent(runId)}/cancel`,
      { method: "POST" },
    );
    const payload = await readResponse<{ cancelled: boolean }>(response);
    return payload.cancelled;
  }

  async steerRun<TOutput = FoundryResult>(
    runId: string,
    message: FoundryMessageInput,
    options: Pick<FoundrySendOptions, "sender"> = {},
  ): Promise<FoundrySteerResult<TOutput>> {
    return readResponse(
      await this.fetcher(
        `${this.baseUrl}/api/runs/${encodeURIComponent(runId)}/steer`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ message, ...options }),
        },
      ),
    );
  }

  async getEvents(filter?: {
    runId?: string;
    agent?: string;
    after?: number;
    category?: FoundryEvent["category"];
  }): Promise<FoundryEvent[]> {
    const query = new URLSearchParams();
    if (filter?.runId) query.set("runId", filter.runId);
    if (filter?.agent) query.set("agent", filter.agent);
    if (filter?.after !== undefined) query.set("after", String(filter.after));
    if (filter?.category) query.set("category", filter.category);
    const suffix = query.size > 0 ? `?${query}` : "";
    const response = await this.fetcher(`${this.baseUrl}/api/events${suffix}`,
      { headers: { accept: "application/json" } },
    );
    return readResponse<FoundryEvent[]>(response);
  }

  async approvals(filter: {
    readonly runId?: string;
    readonly status?: FoundryApprovalStatus;
  } = {}): Promise<ReadonlyArray<FoundryApproval>> {
    const query = new URLSearchParams();
    if (filter.runId) query.set("runId", filter.runId);
    if (filter.status) query.set("status", filter.status);
    const suffix = query.size ? `?${query}` : "";
    return readResponse(await this.fetcher(`${this.baseUrl}/api/approvals${suffix}`));
  }

  /**
   * Send out a child of `parentAgentId`: the same agent with grants fixed
   * before it talks. See runtime.spawnChild.
   */
  async spawnChild(parentAgentId: string, options: SpawnChildOptions): Promise<AgentInstance> {
    return readResponse(await this.fetcher(
      `${this.baseUrl}/api/agent-instances/${encodeURIComponent(parentAgentId)}/children`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(options) },
    ));
  }

  /** Change a child's grants, memory or instructions from its next run. */
  async setChildAccess(
    childAgentId: string,
    update: Partial<Pick<SpawnChildOptions, "access" | "memory" | "instructions">>,
  ): Promise<AgentInstance> {
    return readResponse(await this.fetcher(
      `${this.baseUrl}/api/agent-instances/${encodeURIComponent(childAgentId)}/child-access`,
      { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(update) },
    ));
  }

  /** Reports sent to `agentId` by its children: pending unless `status` says otherwise. */
  async reports(
    agentId: string,
    status: SharedInboxItem["status"] | "all" = "pending",
  ): Promise<ReadonlyArray<SharedInboxItem & { readonly payload: FoundryReport }>> {
    return readResponse(await this.fetcher(
      `${this.baseUrl}/api/agent-instances/${encodeURIComponent(agentId)}/reports?status=${status}`,
    ));
  }

  /** Rows of the application's tool call ledger, newest first. */
  async ledger(query: ToolCallLedgerQuery = {}): Promise<ReadonlyArray<ToolCallLedgerEntry>> {
    const search = new URLSearchParams();
    if (query.instanceId) search.set("instance", query.instanceId);
    if (query.uid) search.set("uid", query.uid);
    if (query.limit) search.set("limit", String(query.limit));
    const suffix = search.size ? `?${search}` : "";
    return readResponse(await this.fetcher(`${this.baseUrl}/api/ledger${suffix}`));
  }

  /** One approval, by id: what a link to it opens. */
  async approval(approvalId: string): Promise<FoundryApproval> {
    return readResponse(await this.fetcher(`${this.baseUrl}/api/approvals/${encodeURIComponent(approvalId)}`));
  }

  async resolveApproval(
    approvalId: string,
    decision: FoundryApprovalDecision,
  ): Promise<FoundryApproval> {
    return readResponse(await this.fetcher(
      `${this.baseUrl}/api/approvals/${encodeURIComponent(approvalId)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision }),
      },
    ));
  }

  /** Mesh threads, newest first: by who started them, the conversation that did, the recipient or status. */
  async threads(filter: {
    readonly agentId?: string;
    readonly conversationId?: string;
    readonly to?: string;
    readonly status?: FoundryMeshThreadStatus;
  } = {}): Promise<ReadonlyArray<FoundryMeshThread>> {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(filter)) if (typeof value === "string") query.set(key, value);
    const suffix = query.size ? `?${query}` : "";
    return readResponse(await this.fetcher(`${this.baseUrl}/api/threads${suffix}`));
  }

  async thread(threadId: string): Promise<FoundryMeshThread> {
    return readResponse(await this.fetcher(`${this.baseUrl}/api/threads/${encodeURIComponent(threadId)}`));
  }

  /** A person's message in a thread, from your record: `runtime.meshHumanMessage`. */
  async meshHumanMessage(threadId: string, input: {
    readonly authorId: string;
    readonly name?: string;
    readonly text: string;
    readonly id?: string;
  }): Promise<FoundryMeshMessage> {
    return readResponse(await this.fetcher(`${this.baseUrl}/api/threads/${encodeURIComponent(threadId)}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    }));
  }

  /** A person takes a thread over: `runtime.meshTakeOver`. */
  async meshTakeOver(threadId: string, options: { readonly by: string; readonly agentId?: string }): Promise<FoundryMeshThread> {
    return readResponse(await this.fetcher(`${this.baseUrl}/api/threads/${encodeURIComponent(threadId)}/take-over`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(options),
    }));
  }

  /** Deliver or discard a message the application's gate held: `runtime.releaseMeshMessage`. */
  async releaseMeshMessage(threadId: string, messageId: string, decision: "deliver" | "discard"): Promise<FoundryMeshThread> {
    return readResponse(await this.fetcher(
      `${this.baseUrl}/api/threads/${encodeURIComponent(threadId)}/held/${encodeURIComponent(messageId)}`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ decision }) },
    ));
  }

  async manifest(): Promise<{
    agents: FoundryManifest;
    application: FoundryApplicationManifest;
    definitions: Readonly<Record<string, {
      capabilities: FoundryCapabilityManifest;
      surfaces: FoundryNativeManifest;
    }>>;
  }> {
    return readResponse(
      await this.fetcher(`${this.baseUrl}/api/manifest`),
    );
  }

  async capabilities(definitionId: string): Promise<FoundryCapabilityManifest> {
    const query = new URLSearchParams({ definition: definitionId });
    return readResponse(await this.fetcher(`${this.baseUrl}/api/capabilities?${query}`));
  }

  async surfaces(definitionId: string): Promise<FoundryNativeManifest> {
    const query = new URLSearchParams({ definition: definitionId });
    return readResponse(await this.fetcher(`${this.baseUrl}/api/surfaces?${query}`));
  }

  async installations(
    agentId: string,
  ): Promise<ReadonlyArray<AgentInstallation>> {
    const query = new URLSearchParams({ agent: agentId });
    return readResponse(
      await this.fetcher(`${this.baseUrl}/api/installations?${query}`),
    );
  }

  async install(agentId: string, installation: AgentInstallation): Promise<AgentInstance> {
    return readResponse(
      await this.fetcher(`${this.baseUrl}/api/installations`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentId, ...installation }),
      }),
    );
  }

  async uninstall(
    agentId: string,
    installation: AgentInstallation,
  ): Promise<AgentInstance> {
    return readResponse(
      await this.fetcher(`${this.baseUrl}/api/installations`, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentId, ...installation }),
      }),
    );
  }

  async accounts(): Promise<ReadonlyArray<AccountSummary>> {
    return readResponse(await this.fetcher(`${this.baseUrl}/api/accounts`));
  }

  async routes(): Promise<ReadonlyArray<Route>> {
    return readResponse(await this.fetcher(`${this.baseUrl}/api/routes`));
  }

  async putRoute(route: Route): Promise<Route> {
    return readResponse(
      await this.fetcher(`${this.baseUrl}/api/routes`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(route),
      }),
    );
  }

  async removeRoute(id: string): Promise<void> {
    await readResponse(
      await this.fetcher(`${this.baseUrl}/api/routes/${encodeURIComponent(id)}`, {
        method: "DELETE",
      }),
    );
  }

  async bindings(): Promise<ReadonlyArray<AgentBinding>> {
    return readResponse(await this.fetcher(`${this.baseUrl}/api/bindings`));
  }

  async putBinding(binding: AgentBinding): Promise<AgentBinding> {
    return readResponse(
      await this.fetcher(`${this.baseUrl}/api/bindings`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(binding),
      }),
    );
  }

  async removeBinding(id: string): Promise<void> {
    await readResponse(
      await this.fetcher(
        `${this.baseUrl}/api/bindings/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      ),
    );
  }

  async resolveGrant(request: ResolveGrantRequest): Promise<RunGrant> {
    return readResponse(
      await this.fetcher(`${this.baseUrl}/api/grants/resolve`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
      }),
    );
  }

  private asUntyped(): FoundryClient<FoundryRouteMap> {
    return this as unknown as FoundryClient<FoundryRouteMap>;
  }
}

export function createFoundryClient<
  TRoutes extends FoundryRouteMap = Record<string, AnyFoundryAgent>,
>(options?: FoundryClientOptions): FoundryClient<TRoutes> {
  return new FoundryClient<TRoutes>(options);
}
