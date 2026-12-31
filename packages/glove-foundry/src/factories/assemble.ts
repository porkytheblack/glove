// An agent of a factory as `defineAgent` takes it. What is the same for every
// agent becomes a value, and what depends on the agent becomes a resolver.

import { resolve } from "node:path";
import type { GloveFoldArgs, ModelAdapter } from "glove-core";
import type { DefineSkillArgs } from "glove-core/extensions";
import { cacheTransmission } from "../cache-transmission.js";
import { runScope } from "../run-scope.js";
import { configureMemory, restrictApp, type AgentInstallation, type FoundryAgentApplication, type FoundryInstallable, type FoundryMemoryProfile, type FoundrySharedTool, install } from "../capabilities.js";
import { composeAgent, type FoundryAgentComponent } from "../composition.js";
import { defineAgent, defineSubagent, isFoundryAgentDefinition, resolveResolvable, type AgentAssemblyContext, type DefineAgentOptions, type FoundryAgentDefinition } from "../definition.js";
import type { DurableSubagents } from "../durable-subagents.js";
import { defineGoals, type FoundryGoalsOptions } from "../guidance.js";
import type { FoundryFileDefinitionKind } from "../identity.js";
import { transmissionPredicate, type AnyFoundryTransmission } from "../integration.js";
import { composePlaybook, type ComposedAgentPlaybook, type ComposedAgentPlaybookInput } from "../playbook.js";
import { defineSchedule, type FoundryScheduleTimingInput } from "../schedule.js";
import { configureLayer, type FoundryLayer } from "../surfaces.js";
import type { Variables } from "./environment.js";
import { called, TextFile, type Parts } from "./parts.js";
import { asHost, hosted, hostedFields, lenderOf } from "./process-env.js";
import { Registries } from "./registries.js";
import type { Path, Problems } from "./problems.js";
import { isFrom, type AgentDocument, type FactoryDocument, type ModelDocument, type PlaybookDocument, type ScheduleDocument, type StageDocument } from "./schema.js";
import { nextStageTool, stageOf, type StageStep } from "./stages.js";
import { assertPlaces, fill, fillText, isFixed, isOfAgent, ofAgent } from "./text.js";

/** Something that depends on the agent, as every field of a definition may. */
type Resolver<T = unknown> = (definition: FoundryAgentDefinition, context: AgentAssemblyContext<any>) => T | Promise<T>;
/** What a list of the file is made of: single values, lists of them, or resolvers of either. */
type Entry = unknown;

export interface Workshop {
  readonly document: FactoryDocument;
  readonly parts: Parts;
  readonly problems: Problems;
  /** The variables of the file. In the document they are filled in already, and in text files they aren't. */
  readonly variables: Variables;
  /** The route or name by which `delegates` finds an agent. */
  readonly routeOf: (name: string) => string;
  /** Another agent of the same file. */
  readonly sibling: (name: string) => Promise<FoundryAgentDefinition>;
}

const LISTS = ["tools", "skills", "subagents", "delegates", "memory", "schedules", "playbooks"] as const;
const SINGLES = ["model", "goals", "builtins", "maxTurns"] as const;
type ListField = (typeof LISTS)[number];
type SingleField = (typeof SINGLES)[number];

/** What an agent always has, or has in one of its stages. */
interface Surface extends StageStep {
  readonly prompt?: unknown;
  readonly lists: Readonly<Partial<Record<ListField, ReadonlyArray<Entry>>>>;
  readonly singles: Readonly<Partial<Record<SingleField, unknown>>>;
}

/** Fields that are data and nothing else. */
const DATA = ["description", "tags", "eventDelivery", "serverMode", "maxRetries", "maxConsecutiveErrors", "enableToolResultSummary", "answerWaitMs", "runTimeoutMs", "maxConcurrentRuns"] as const satisfies ReadonlyArray<keyof AgentDocument>;
/** Fields that are taken as they are from code, and are otherwise data. */
const TAKEN = [
  "compactionLimit", "mesh", "terminals", "caches", "vault", "store", "toolCallIds", "accountSessions", "mcpAdapter", "displayManager", "filterTools", "hooks", "facts", "forms", "contextProviders",
  "inboxes", "calls", "workingEnvironment", "repl", "eventFormatter", "prepareEvent", "configure", "build", "spawn", "run", "handler",
] as const satisfies ReadonlyArray<keyof AgentDocument>;

export async function assembleAgent(name: string, workshop: Workshop): Promise<FoundryAgentDefinition> {
  return new Assembly(name, workshop).definition();
}

class Assembly {
  private readonly agent: AgentDocument;
  private readonly components = new Set<FoundryAgentComponent>();
  private readonly named = new Map<string, FoundryAgentComponent>();

  constructor(private readonly name: string, private readonly shop: Workshop) {
    this.agent = { ...shop.document.defaults, ...shop.document.agents[name]! };
  }

  async definition(): Promise<FoundryAgentDefinition> {
    const { agent, shop: { problems } } = this;
    for (const [index, ref] of (agent.components ?? []).entries()) await problems.attempt([...this.at("components"), index], () => this.component(ref));
    const installations = await this.installations();
    const layers = await this.list<string | { layer: string; config?: unknown }>("layers", agent.layers, async (entry) => {
      const layer = await this.component(typeof entry === "string" ? entry : entry.layer, ["layer"]) as FoundryLayer<any>;
      return typeof entry === "string" ? layer : configureLayer(layer, entry.config as never);
    });
    const subscribers = await this.list<string>("subscribers", agent.subscribers, (entry) => this.component(entry, ["subscriber"]));

    const always = await this.surface(agent, (field) => this.at(field));
    const stages: Surface[] = [];
    for (const [stage, document] of Object.entries(agent.stages ?? {})) {
      stages.push({ ...await this.surface(document, (field) => [...this.at("stages"), stage, field], stage), name: stage, ...(document.until ? { until: document.until } : {}) });
    }

    const fields: Record<string, unknown> = {};
    for (const field of DATA) fields[field] = agent[field];
    for (const field of TAKEN) fields[field] = await this.taken(field);
    fields.compactionInstructions = await this.text(agent.compactionInstructions, this.at("compactionInstructions"));
    const durableSubagents = await this.durableSubagents();
    const joined = joinSurfaces(always, stages);
    const isWritten = (field: "model" | "systemPrompt") => agent[field] !== undefined || (stages.length > 0 && Object.values(agent.stages!).every((stage) => stage[field] !== undefined));
    if (!agent.run && !agent.handler && !agent.spawn) {
      if (!isWritten("model")) problems.add(["agents", this.name], "This agent has no model. Give it one, or give one to all with defaults.");
      if (!isWritten("systemPrompt")) problems.add(["agents", this.name], "This agent has no systemPrompt.");
    }
    problems.throwAny();
    const definition = await problems.attempt(["agents", this.name], () => {
      return defineAgent({
        ...given(fields),
        ...joined,
        ...given({ layers: ofEntries(layers), subscribers: ofEntries(subscribers), durableSubagents }),
        // Whatever the file names, wherever it does, is in the catalogue.
        ...(this.components.size ? { components: composeAgent(...this.components) } : {}),
        ...(installations.length ? { installations } : {}),
        // The schema and the lists above have what each of these fields takes.
      } as unknown as DefineAgentOptions);
    });
    problems.throwAny();
    return definition!;
  }

  /** Where a field is written: with the agent, or with the defaults. */
  private at(field: string): Path {
    return Object.hasOwn(this.shop.document.agents[this.name]!, field) ? ["agents", this.name, field] : ["defaults", field];
  }

  /** A definition that belongs in the catalogue of this agent. */
  private async component(ref: string, kinds: ReadonlyArray<FoundryFileDefinitionKind> = ["tool", "application", "mcp", "memory", "layer", "subscriber"]): Promise<FoundryAgentComponent> {
    const { value, kind, id } = await this.shop.parts.find(ref, kinds);
    const other = this.named.get(`${kind} ${id}`);
    if (other && other !== value) throw new Error(`"${ref}" is another ${called(kind)} "${id}" than the one that this agent has already. An agent tells them apart by their names, so it can have one of the two.`);
    this.named.set(`${kind} ${id}`, value as FoundryAgentComponent);
    this.components.add(value as FoundryAgentComponent);
    return value as FoundryAgentComponent;
  }

  /** Each entry of a list, whether it is written here or in code. */
  private async list<T>(_field: string, written: unknown, make: (entry: T, path: Path) => unknown, path: Path = this.at(_field)): Promise<ReadonlyArray<Entry> | undefined> {
    if (written === undefined) return undefined;
    const { parts, problems } = this.shop;
    if (isFrom(written)) return [await problems.attempt(path, () => parts.value(written))];
    const entries: Entry[] = [];
    for (const [index, entry] of (written as ReadonlyArray<T>).entries()) {
      entries.push(await problems.attempt([...path, index], () => isFrom(entry) ? parts.value(entry) : make(entry, [...path, index])));
    }
    return entries;
  }

  private async taken(field: (typeof TAKEN)[number]): Promise<unknown> {
    const written = this.agent[field];
    const { parts, problems } = this.shop;
    if (isFrom(written)) return problems.attempt(this.at(field), () => parts.value(written));
    if (typeof written !== "object") return written;
    // Terminals and a vault can take templates and tools from code.
    const settings: Record<string, unknown> = { ...written };
    for (const [key, value] of Object.entries(settings)) if (isFrom(value)) settings[key] = await problems.attempt([...this.at(field), key], () => parts.value(value));
    return settings;
  }

  /** A text of the file, of a text file, or from code. */
  private async text(written: unknown, path: Path): Promise<string | Resolver<string> | undefined> {
    if (written === undefined) return undefined;
    return this.shop.problems.attempt(path, async () => {
      const value = isFrom(written) ? await this.shop.parts.value(written) : written;
      if (typeof value === "function") return value as Resolver<string>;
      const text = value instanceof TextFile ? String(this.shop.variables.fillText(value.text.trim())) : value;
      if (typeof text !== "string") throw new Error("This has to be a text, or a function that returns one.");
      if (isFrom(written) && !(value instanceof TextFile)) return text;
      assertPlaces(text);
      return isFixed(text) ? text : (_definition: FoundryAgentDefinition, context: AgentAssemblyContext) => fillText(text, context);
    });
  }

  private async model(written: ModelDocument | undefined, path: Path): Promise<unknown> {
    if (written === undefined) return undefined;
    const { document: { models = {} }, parts, problems } = this.shop;
    return problems.attempt(path, async () => {
      const seen: string[] = [];
      let meant = written;
      while (typeof meant === "string") {
        if (seen.includes(meant)) throw new Error(`The model "${meant}" means itself.`);
        seen.push(meant);
        const next: ModelDocument | undefined = Object.hasOwn(models, meant) ? models[meant] : undefined;
        if (next === undefined) throw new Error(`There is no model "${meant}" in models.${Object.keys(models).length ? ` There ${Object.keys(models).length > 1 ? "are" : "is"} ${Object.keys(models).map((one) => `"${one}"`).join(", ")}.` : ""}`);
        meant = next;
      }
      if (isFrom(meant)) return parts.value(meant);
      const { providers, createAdapter } = await import("glove-core/models/providers");
      const options = meant as Parameters<typeof createAdapter>[0];
      if (!Object.hasOwn(providers, options.provider)) throw new Error(`There is no provider "${options.provider}". There are ${Object.keys(providers).join(", ")}.`);
      const provider = providers[options.provider]!;
      // A key that the factory was given comes before the host's.
      const { env } = this.shop.variables;
      const apiKey = options.apiKey ?? env[provider.envVar];
      const own = { ...given({ apiKey, accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY, sessionToken: env.AWS_SESSION_TOKEN }), ...options };
      if (options.baseURL === undefined) return () => hosted(asHost(() => createAdapter(own)));
      // The host's key goes to the provider that it is for, and to no other address that a factory names.
      if (!apiKey && provider.requiresApiKey !== false) throw new Error("A model with a baseURL of its own needs an apiKey of its own too, such as apiKey: \"{{env.MODEL_KEY}}\".");
      return () => createAdapter(own);
    });
  }

  private async surface(document: AgentDocument | StageDocument, at: (field: string) => Path, stage?: string): Promise<Surface> {
    const { problems, routeOf } = this.shop;
    const list = <T>(field: ListField, make: (entry: T, path: Path) => unknown) => this.list(field, document[field], make, at(field));
    const refs = new Map<string, string>();
    const lists = {
      tools: await list<string>("tools", async (ref) => {
        const tool = await this.tool(ref);
        const other = refs.get(tool.name);
        if (other !== undefined && other !== ref) throw new Error(`"${ref}" and "${other}" are both "${tool.name}" to the model, which can't tell them apart.`);
        refs.set(tool.name, ref);
        return tool;
      }),
      skills: await list<NonNullable<Exclude<AgentDocument["skills"], { from: string }>>[number] & { name: string }>("skills", async (skill, path) => {
        const { name, description, exposeToAgent, instructions } = skill as { name: string; description?: string; exposeToAgent?: boolean; instructions: unknown };
        const text = await this.text(instructions, [...path, "instructions"]);
        return (definition: FoundryAgentDefinition, context: AgentAssemblyContext): DefineSkillArgs => ({
          name,
          ...given({ description, exposeToAgent }),
          handler: async () => resolveEntry<string>(text, definition, context),
        });
      }),
      subagents: await list<Record<string, unknown>>("subagents", (subagent, path) => this.subagent(subagent as never, path)),
      delegates: await list<{ agent: string; description?: string }>("delegates", ({ agent, description }) => ({ agent: routeOf(agent), ...given({ description }) })),
      memory: await list<string | { profile: string; config?: unknown }>("memory", async (entry) => {
        const profile = await this.component(typeof entry === "string" ? entry : entry.profile, ["memory"]) as FoundryMemoryProfile;
        return typeof entry === "string" ? profile : configureMemory(profile, entry.config as never);
      }),
      schedules: await list<ScheduleDocument>("schedules", (schedule) => scheduleOf(schedule)),
      playbooks: await list<PlaybookDocument>("playbooks", (playbook) => this.playbook(playbook)),
    };
    const { goals, builtins, maxTurns } = document;
    const taken = async (written: unknown, field: string) => isFrom(written) ? problems.attempt(at(field), () => this.shop.parts.value(written)) : written;
    return {
      name: stage ?? this.name,
      ...given({ prompt: await this.text(document.systemPrompt, at("systemPrompt")) }),
      lists: given(lists),
      singles: given({
        model: await this.model(document.model, at("model")),
        goals: goals && !isFrom(goals) ? await problems.attempt(at("goals"), () => this.goals(goals, stage)) : await taken(goals, "goals"),
        builtins: await taken(builtins, "builtins"),
        maxTurns: await taken(maxTurns, "maxTurns"),
      }),
    };
  }

  /** A tool that the agent always has, without installing it. */
  private async tool(ref: string): Promise<GloveFoldArgs<any>> {
    const shared = (await this.shop.parts.find(ref, ["tool"])).value as FoundrySharedTool;
    if (!shared.tool) throw new Error(`The tool "${ref}" is made for each installation. Put it in installations, as { tool: ${ref} }.`);
    const lender = lenderOf(shared);
    return lender ? hostedFields(shared.tool, lender) : shared.tool;
  }

  private async subagent({ name, description, systemPrompt, model, tools = [], ...rest }: { name: string; description: string; systemPrompt: unknown; model?: ModelDocument; tools?: ReadonlyArray<string> }, path: Path): Promise<Entry> {
    const prompt = await this.text(systemPrompt, [...path, "systemPrompt"]);
    const adapter = await this.model(model, [...path, "model"]);
    const own: GloveFoldArgs<any>[] = [];
    for (const [index, ref] of tools.entries()) {
      const tool = await this.shop.problems.attempt([...path, "tools", index], () => this.tool(ref));
      if (tool) own.push(tool);
    }
    return async (definition: FoundryAgentDefinition, context: AgentAssemblyContext) => defineSubagent({
      name,
      description,
      ...rest,
      systemPrompt: await resolveEntry<string>(prompt, definition, context),
      ...given({ model: adapter === undefined ? undefined : await resolveEntry<ModelAdapter>(adapter, definition, context) }),
      tools: own,
    });
  }

  private async goals({ adapter, scope, program }: Exclude<NonNullable<AgentDocument["goals"]>, { from: string }>, stage: string | undefined): Promise<Entry> {
    assertPlaces(program);
    const kept = adapter ? await this.shop.parts.value(adapter) : goalsInAFile;
    return async (definition: FoundryAgentDefinition, context: AgentAssemblyContext) => defineGoals({
      adapter: await resolveEntry<FoundryGoalsOptions["adapter"]>(kept, definition, context),
      // A stage belongs to the agent, and so do the goals that end it.
      scope: scope ?? (stage ? "instance" : "conversation"),
      program: fill({ key: program.key ?? stage ?? "goals", goals: program.goals }, context),
    });
  }

  private async playbook(document: PlaybookDocument): Promise<Entry> {
    const { parts } = this.shop;
    const part = async <T>(ref: string, kind: FoundryFileDefinitionKind) => (await parts.find(ref, [kind])).value as T;
    const app = (ref: string) => this.component(ref, ["application"]) as Promise<FoundryAgentApplication>;
    const { transmission: written, match, directives, applications, outbound, caches, ...rest } = document;
    const transmission = (isFrom(written) ? await parts.value(written) : await part(written, "transmission")) as AnyFoundryTransmission;
    assertPlaces({ match: match?.predicate?.parameters, routes: match?.routes, directives, outbound, caches });
    const composed = {
      ...rest,
      transmission,
      ...given({
        match: match && given({
          event: match.event && await part(match.event, "event"),
          predicate: match.predicate && given({ definition: await part(match.predicate.definition, "predicate"), parameters: match.predicate.parameters }),
        }),
        directives: directives && await Promise.all(directives.map(async ({ action, ...directive }) => ({ ...directive, action: await part(action, "action") }))),
        applications: applications && await Promise.all(applications.map(app)),
        outbound: outbound && await Promise.all(outbound.map(async ({ route, application, event, account, applicationAccount, instruction }) => given({
          route: { id: route }, application: application && await app(application), event: event && await part(event, "event"),
          account: account && { id: account }, applicationAccount: applicationAccount && { id: applicationAccount }, instruction,
        }))),
        caches,
      }),
    };
    const named = [...composed.applications ?? [], ...(composed.outbound ?? []).flatMap(({ application }) => application || [])];
    const compose = (context?: AgentAssemblyContext): ComposedAgentPlaybook => {
      const filled = <T>(value: T): T => context ? fill(value, context) : value;
      return composePlaybook({
        ...composed,
        ...given({
          match: composed.match && given({
            ...composed.match,
            routes: match?.routes && filled(match.routes).map((id) => ({ id })),
            predicate: composed.match.predicate && given({ ...composed.match.predicate, parameters: filled(match?.predicate?.parameters) }),
          }),
          caches: filled(caches),
          directives: composed.directives?.map((directive, index) => ({ ...directive, ...filled({ instruction: directive.instruction, ...given({ parameters: directives![index]!.parameters }) }) })),
          outbound: composed.outbound?.map((one, index) => {
            const { route, account, applicationAccount, instruction } = filled(outbound![index]!);
            return given({ ...one, route: { id: route }, account: account && { id: account }, applicationAccount: applicationAccount && { id: applicationAccount }, instruction });
          }),
        }),
      } as unknown as ComposedAgentPlaybookInput);
    };
    // What doesn't fit shows now, and not when the agent runs.
    compose();
    const predicate = (composed.match as { predicate?: { definition: { id: string } } } | undefined)?.predicate?.definition;
    if (predicate && !transmissionPredicate(transmission, predicate.id)) throw new Error(`The transmission "${isFrom(written) ? transmission.id : written}" doesn't have the predicate "${predicate.id}". List it in the predicates of that transmission.`);
    // It is there while the apps that it needs are installed.
    return ofAgent((_definition: FoundryAgentDefinition, context: AgentAssemblyContext) => {
      const installed = new Set(context.installations.filter(({ kind }) => kind === "application").map(({ id }) => id));
      const owners = [...this.components].filter((one): one is FoundryAgentApplication => "transmissions" in one && (one as FoundryAgentApplication).transmissions!.includes(transmission as never));
      const isOwned = transmission === cacheTransmission as unknown || owners.some(({ id }) => installed.has(id));
      return isOwned && named.every(({ id }) => installed.has(id)) ? [compose(context)] : [];
    });
  }

  private async installations(): Promise<AgentInstallation[]> {
    const made: AgentInstallation[] = [];
    for (const [index, entry] of (this.agent.installations ?? []).entries()) {
      await this.shop.problems.attempt([...this.at("installations"), index], async () => {
        const [ref, kind] = "app" in entry ? [entry.app, "application"] as const : "mcp" in entry ? [entry.mcp, "mcp"] as const : [entry.tool, "tool"] as const;
        const definition = await this.component(ref, [kind]) as FoundryInstallable;
        const checked = definition.config?.safeParse(entry.config ?? {});
        if (checked && !checked.success) throw new Error(`This config doesn't fit "${ref}". ${checked.error.issues.map(({ path, message }: { path: PropertyKey[]; message: string }) => [path.join("."), message].filter(Boolean).join(": ")).join(" ")}`);
        const account = "account" in entry ? entry.account : undefined;
        if (account !== undefined && Registries.isRef(ref)) throw new Error(`Which account "${ref}" uses is up to each agent. Leave account out, and give it to the agent when you create it.`);
        made.push(install(definition as FoundrySharedTool<any>, entry.config as never, account ? { account: { id: account } as never } : undefined));
      });
    }
    return made;
  }

  private async durableSubagents(): Promise<DurableSubagents | undefined> {
    const { parts, problems, sibling } = this.shop;
    if (!this.agent.durableSubagents) return undefined;
    const made: Record<string, unknown> = {};
    for (const [name, { agent, description, eventDelivery, cleanup, inherit }] of Object.entries(this.agent.durableSubagents)) {
      const path = [...this.at("durableSubagents"), name];
      made[name] = await problems.attempt([...path, "agent"], async () => {
        const definition = isFrom(agent) ? await parts.value(agent) : await sibling(agent);
        if (!isFoundryAgentDefinition(definition)) throw new Error("This isn't an agent definition.");
        const apps = inherit?.apps && await Promise.all(inherit.apps.map(async ({ app, ...limits }) => restrictApp(await this.component(app, ["application"]) as FoundryAgentApplication, limits)));
        const { memory } = inherit ?? {};
        const profiles = typeof memory === "object" && memory.profiles && await Promise.all(memory.profiles.map(async (ref) => (await parts.find(ref, ["memory"])).id));
        return {
          agent: definition,
          ...given({ description, eventDelivery, cleanup: cleanup && await parts.value(cleanup) }),
          ...(inherit ? { inherit: { ...inherit, ...given({ apps }), ...(profiles && typeof memory === "object" ? { memory: { ...memory, profiles } } : {}) } } : {}),
        };
      });
    }
    return Object.values(made).includes(undefined) ? undefined : made as unknown as DurableSubagents;
  }
}

function scheduleOf({ cron, timezone, every, after, at, misfire, ...rest }: ScheduleDocument): Entry {
  assertPlaces({ ...rest, cron, timezone, every, after, at });
  if (timezone !== undefined && cron === undefined) throw new Error("A timezone goes with cron.");
  if (misfire !== undefined && cron === undefined && every === undefined) throw new Error("misfire goes with cron or every.");
  const timing = given({
    ...(cron !== undefined ? { kind: "cron", expression: cron, timezone } : every !== undefined ? { kind: "every", interval: every } : after !== undefined ? { kind: "after", duration: after } : { kind: "at", at }),
    misfire,
  }) as FoundryScheduleTimingInput;
  const schedule = { ...rest, timing };
  return isFixed(schedule) ? defineSchedule(schedule) : ofAgent((_definition: FoundryAgentDefinition, context: AgentAssemblyContext) => defineSchedule(fill(schedule, context)));
}

/** Goals of agents whose factory names no other place for them. */
async function goalsInAFile(): Promise<FoundryGoalsOptions["adapter"]> {
  const [{ createSqliteMemoryAdapters }, { MemorySchema }] = await Promise.all([import("glove-memory/sqlite"), import("glove-memory/core")]);
  return createSqliteMemoryAdapters({ file: resolve(runScope()?.directory ?? ".", ".foundry/data/goals.sqlite"), namespace: "factories", schema: new MemorySchema() }).goals;
}

// ─── What an agent has in the stage it is in ─────────────────────────────────

const given = <T extends object>(fields: T): { [Key in keyof T]: Exclude<T[Key], undefined> } =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as never;

async function resolveEntry<T>(entry: Entry, definition: FoundryAgentDefinition, context: AgentAssemblyContext<any>): Promise<T> {
  return await (typeof entry === "function" ? resolveResolvable((entry as Resolver<T>)(definition, context)) : entry) as T;
}

/** The entries as one list, as soon as nothing in them has to wait for an agent. */
function ofEntries(entries: ReadonlyArray<Entry> | undefined): unknown {
  if (entries === undefined) return undefined;
  if (!entries.some((entry) => typeof entry === "function")) return entries.flat();
  return madeOf(entries, async (definition: FoundryAgentDefinition, context: AgentAssemblyContext) =>
    (await Promise.all(entries.map((entry) => resolveEntry(entry, definition, context)))).flat());
}

/** What is made of entries can be known without a run when all of them can. */
const madeOf = <T extends Resolver>(entries: ReadonlyArray<Entry>, resolver: T): T => entries.every(isOfAgent) ? ofAgent(resolver) : resolver;

function joinSurfaces(always: Surface, stages: ReadonlyArray<Surface>): Record<string, unknown> {
  const all = [always, ...stages];
  const now = ({ agentInstance }: AgentAssemblyContext): ReadonlyArray<Surface> => {
    const stage = stageOf(stages, agentInstance);
    return stage ? [always, stage] : [always];
  };
  const fields: Record<string, unknown> = {};
  for (const field of LISTS) {
    const own = field === "tools" && stages.length ? [...always.lists.tools ?? [], (definition: FoundryAgentDefinition, context: AgentAssemblyContext) => nextStageTool(definition, context, stages) ?? []] : always.lists[field];
    if (!stages.some(({ lists }) => lists[field])) fields[field] = ofEntries(own);
    else fields[field] = madeOf([...own ?? [], ...stages.flatMap(({ lists }) => lists[field] ?? [])], async (definition: FoundryAgentDefinition, context: AgentAssemblyContext) => {
      const entries = [...own ?? [], ...stageOf(stages, context.agentInstance)?.lists[field] ?? []];
      return (await Promise.all(entries.map((entry) => resolveEntry(entry, definition, context)))).flat();
    });
  }
  for (const field of SINGLES) {
    if (!stages.some(({ singles }) => field in singles)) fields[field] = always.singles[field];
    else fields[field] = (definition: FoundryAgentDefinition, context: AgentAssemblyContext) => resolveEntry([...now(context)].reverse().find(({ singles }) => field in singles)?.singles[field], definition, context);
  }
  if (!stages.length) fields.systemPrompt = always.prompt;
  else if (all.some(({ prompt }) => prompt !== undefined)) fields.systemPrompt = async (definition: FoundryAgentDefinition, context: AgentAssemblyContext) => {
    const texts = await Promise.all(now(context).map(({ prompt }) => resolveEntry<string | undefined>(prompt, definition, context)));
    return texts.filter(Boolean).join("\n\n");
  };
  return given(fields);
}

type Handled = (typeof DATA | typeof TAKEN | typeof LISTS | typeof SINGLES)[number] | "systemPrompt" | "compactionInstructions" | "components" | "installations" | "layers" | "subscribers" | "durableSubagents" | "stages";
type None<Left extends never> = Left;
/** Doesn't compile when a field of the file isn't used for anything. */
export type Unhandled = None<Exclude<keyof AgentDocument, Handled>>;
