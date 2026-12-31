// What a factory file may say. Every field of `defineAgent` has its place
// here under the same name, which the types check.

import { z } from "zod";
import type { DefineAgentOptions } from "../definition.js";
import { eventPolicySchema } from "../event-delivery.js";

/** One word, as in a route. */
const NAME = /^[a-z][a-z0-9-]*$/;
const name = z.string().regex(NAME, "Use lowercase letters, digits and hyphens, and start with a letter.");

/** A value from another file: what a module exports, or the text of a Markdown or text file. */
export const from = z.strictObject({
  from: z.string().min(1).describe("Path to the file, from this one."),
  export: z.string().min(1).optional().describe("Which export of the module. The default export when left out."),
}).describe("A value from another file: an export of a module, or the text of a .md or .txt file.");
export type From = z.infer<typeof from>;

/** A definition of the project, by its name in the folder or by the path to its file. */
const part = z.string().min(1).describe("The name of a definition in this folder, or the path to its file.");
const text = z.union([z.string().min(1), from], "Write a text, or { from: ./file.md } for one from a file.");
const data = z.record(z.string(), z.unknown());
const count = z.number().int().positive("This has to be above 0.");
const countOrFrom = z.union([count, from], "Write a whole number above 0, or { from: ./file.ts } for one from code.");
const listOf = <T extends z.ZodType>(entry: T) => z.union([from, z.array(z.union([entry, from]))], "Write a list, also when there is one thing in it.");

const model = z.union([
  z.string().min(1).describe("A name from `models`."),
  from,
  z.looseObject({ provider: z.string().min(1), model: z.string().min(1).optional() }).describe("Options of createAdapter."),
], "Write { provider: …, model: … }, or a name from `models`.");

const installation = z.union([
  z.strictObject({ app: part, account: z.string().min(1).optional(), config: z.unknown() }),
  z.strictObject({ tool: part, config: z.unknown() }),
  z.strictObject({ mcp: part, account: z.string().min(1).optional(), config: z.unknown() }),
], "Say what is installed by its kind, as { app: host:github }, { tool: … } or { mcp: … }.");

const goals = z.strictObject({
  adapter: from.optional().describe("Where progress is kept. A SQLite file in .foundry/data when left out."),
  scope: z.enum(["conversation", "instance"]).optional(),
  program: z.strictObject({
    key: z.string().min(1).optional(),
    goals: z.array(z.strictObject({
      key: z.string().min(1),
      title: z.string().min(1),
      objective: z.string().min(1),
      locked: z.boolean().optional(),
      items: z.array(z.strictObject({ key: z.string().min(1), label: z.string().min(1), locked: z.boolean().optional() })).min(1),
    })).min(1),
  }),
});

const schedule = z.strictObject({
  name: z.string().min(1),
  description: z.string().optional(),
  message: z.string().min(1),
  payload: z.unknown().optional(),
  enabled: z.boolean().optional(),
  cron: z.string().min(1).optional(),
  timezone: z.string().min(1).optional(),
  every: z.string().min(1).optional(),
  after: z.string().min(1).optional(),
  at: z.string().min(1).optional(),
  misfire: z.enum(["fire-once", "skip", "catch-up"]).optional(),
}).refine((one) => [one.cron, one.every, one.after, one.at].filter((when) => when !== undefined).length === 1, "Say when, with exactly one of cron, every, after and at.");

const playbook = z.strictObject({
  name: z.string().min(1),
  enabled: z.boolean().optional(),
  transmission: z.union([part, from]),
  match: z.strictObject({
    event: part.optional(),
    routes: z.array(z.string().min(1)).optional(),
    predicate: z.strictObject({ definition: part, parameters: data.optional() }).optional(),
  }).optional(),
  directives: z.array(z.strictObject({ action: part, instruction: z.string().min(1), parameters: data.optional() })).optional(),
  applications: z.array(part).optional(),
  outbound: z.array(z.strictObject({
    route: z.string().min(1),
    application: part.optional(),
    event: part.optional(),
    account: z.string().min(1).optional(),
    applicationAccount: z.string().min(1).optional(),
    instruction: z.string().min(1).optional(),
  })).optional(),
  caches: z.array(z.strictObject({ cache: z.string().min(1), write: z.array(data).min(1) })).optional(),
  serialization: data.optional(),
});

const skill = z.strictObject({
  name: z.string().min(1),
  description: z.string().min(1).optional(),
  exposeToAgent: z.boolean().optional(),
  instructions: text,
});

const subagent = z.strictObject({
  name: z.string().min(1),
  description: z.string().min(1),
  systemPrompt: text,
  model: model.optional(),
  tools: z.array(part).optional(),
  durable: z.boolean().optional(),
  maxTurns: count.optional(),
  compactionLimit: count.optional(),
});

const durableSubagent = z.strictObject({
  agent: z.union([name, from]).describe("An agent of this file, or a definition from another one."),
  description: z.string().min(1).optional(),
  eventDelivery: eventPolicySchema.optional(),
  cleanup: from.optional(),
  inherit: z.strictObject({
    context: z.boolean().optional(),
    tools: z.array(z.string().min(1)).optional(),
    memory: z.union([
      z.enum(["isolated", "shared"]),
      z.strictObject({ scope: z.enum(["isolated", "shared"]), access: z.enum(["reader", "curator"]).optional(), profiles: z.array(part).optional() }),
    ]).optional(),
    apps: z.array(z.strictObject({
      app: part,
      tools: z.array(z.string().min(1)).optional(),
      operations: z.array(z.string().min(1)).optional(),
      transmissions: z.array(z.string().min(1)).optional(),
    })).optional().describe("Apps this agent has installed that the worker uses too, and which of their tools it gets."),
  }).optional(),
});

/** What a stage may change. Lists add to what the agent always has, anything else takes its place. */
const staged = {
  systemPrompt: text.optional(),
  model: model.optional(),
  maxTurns: countOrFrom.optional(),
  tools: listOf(part).optional(),
  skills: listOf(skill).optional(),
  subagents: listOf(subagent).optional(),
  delegates: listOf(z.strictObject({ agent: z.string().min(1), description: z.string().min(1).optional() })).optional(),
  memory: listOf(z.union([part, z.strictObject({ profile: part, config: z.unknown() })])).optional(),
  goals: z.union([goals, from]).optional(),
  schedules: listOf(schedule).optional(),
  playbooks: listOf(playbook).optional(),
  builtins: z.union([from, z.array(z.string().min(1)), z.strictObject({ allow: z.array(z.string().min(1)) }), z.strictObject({ block: z.array(z.string().min(1)) })]).optional(),
};

const stage = z.strictObject({
  ...staged,
  until: z.string().min(1).optional().describe("When this stage is over. The agent decides, and moves on with next_stage."),
});

/** A variable that Foundry passes down. What stands in place of a description is its default. */
const variable = z.union([
  z.null(),
  z.string(),
  z.number(),
  z.boolean(),
  z.strictObject({
    description: z.string().min(1).optional(),
    default: z.union([z.string(), z.number(), z.boolean()]).optional().describe("What it is when Foundry has none. A number or a boolean says that Foundry's has to be one too."),
    optional: z.boolean().optional().describe("Whether the factory can do without it."),
  }),
], "Write its default, or nothing, or { default, description, optional }.");
const variableName = z.string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "Use letters, digits and underscores, and don't start with a digit.")
  .refine((one) => !/^(GLOVE_FOUNDRY|STATION)_/.test(one), "Names that begin with GLOVE_FOUNDRY_ or STATION_ are Foundry's own.");

/** The fields of `defineAgent`, by their own names. */
const fields = {
  ...staged,
  description: z.string().min(1),
  tags: z.array(z.string().min(1)).optional(),
  components: z.array(part).optional(),
  installations: z.array(installation).optional(),
  layers: listOf(z.union([part, z.strictObject({ layer: part, config: z.unknown() })])).optional(),
  subscribers: listOf(part).optional(),
  durableSubagents: z.record(name, durableSubagent).optional(),
  mesh: z.union([z.literal(true), from, z.strictObject({ waitMs: z.number().nonnegative().optional(), peers: from.optional(), link: from.optional(), mount: from.optional(), include: from.optional(), filter: from.optional() })]).optional(),
  terminals: z.union([z.boolean(), from, z.strictObject({ inReplies: z.boolean().optional(), prime: z.boolean().optional(), scope: z.enum(["agent", "conversation"]).optional(), templates: from.optional(), speaker: from.optional() })]).optional(),
  caches: z.union([z.boolean(), from]).optional(),
  vault: z.union([z.boolean(), from, z.strictObject({ http: z.boolean().optional(), sign: z.boolean().optional(), waitMs: z.number().nonnegative().optional(), tools: from.optional() })]).optional(),
  eventDelivery: eventPolicySchema.optional(),

  serverMode: z.boolean().optional(),
  maxRetries: z.number().int().nonnegative().optional(),
  maxConsecutiveErrors: count.optional(),
  compactionLimit: countOrFrom.optional(),
  compactionInstructions: text.optional(),
  enableToolResultSummary: z.boolean().optional(),
  answerWaitMs: z.number().nonnegative().optional(),
  runTimeoutMs: count.optional(),
  maxConcurrentRuns: count.optional(),

  // Code of the project.
  store: from.optional(),
  toolCallIds: from.optional(),
  accountSessions: from.optional(),
  mcpAdapter: from.optional(),
  displayManager: from.optional(),
  filterTools: from.optional(),
  hooks: from.optional(),
  facts: from.optional(),
  forms: from.optional(),
  contextProviders: from.optional(),
  inboxes: from.optional(),
  calls: from.optional(),
  workingEnvironment: from.optional(),
  repl: from.optional(),
  eventFormatter: from.optional(),
  prepareEvent: from.optional(),
  configure: from.optional(),
  build: from.optional(),
  spawn: from.optional(),
  run: from.optional(),
  handler: from.optional(),
} satisfies Record<Exclude<keyof DefineAgentOptions, "id">, z.ZodType>;

export const agent = z.strictObject({ ...fields, stages: z.record(name, stage).optional() });

export const factory = z.strictObject({
  description: z.string().min(1).optional().describe("What the agents of this file are for."),
  env: z.record(variableName, variable, "Write each variable by its name with its default after it, as in TONE: friendly. This is not a list.").optional().describe("The variables that the factory takes from Foundry, for `{{env.NAME}}` and its code."),
  models: z.record(z.string().min(1), model).optional().describe("Models by name, for `model` below."),
  defaults: agent.omit({ stages: true, durableSubagents: true }).partial().optional().describe("Fields for every agent that doesn't have its own."),
  agents: z.record(name, agent),
}).refine(({ agents }) => Object.keys(agents).length > 0, { path: ["agents"], message: "A factory has at least one agent." });

export type FactoryDocument = z.infer<typeof factory>;
export type AgentDocument = z.infer<typeof agent>;
export type StageDocument = z.infer<typeof stage>;
export type ModelDocument = z.infer<typeof model>;
export type PlaybookDocument = z.infer<typeof playbook>;
export type ScheduleDocument = z.infer<typeof schedule>;

export const isFrom = (value: unknown): value is From => from.safeParse(value).success;
