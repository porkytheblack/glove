// Texts with places that are filled for each agent: `{{context.company}}`,
// or `{{context.company ?? your company}}` when it may be missing. Those of the
// environment, such as `{{env.MODEL}}`, are filled when the factory is read.

import type { AgentAssemblyContext } from "../definition.js";

const PLACE = /\\\{\{|\{\{\s*([^{}]*?)\s*\}\}/g;
const KEY = /^[A-Za-z0-9_][\w-]*(?:\/[\w-]+)*$/;
const ROOTS = ["agent", "context", "conversation", "installations", "workspaceId"];

/** What a place can lead to: data of the agent and of the conversation that it is in. */
function readFrom({ agentInstance, conversation, installations, workspaceId }: AgentAssemblyContext, path: string): unknown {
  const { id, name, description, context } = agentInstance;
  const scope = {
    agent: { id, name, description },
    context,
    conversation: { id: conversation.id, title: conversation.title, context: conversation.context },
    installations: Object.fromEntries(installations.map((one) => [one.id, { accountId: one.accountId, config: one.config }])),
    workspaceId,
  };
  return path.split(".").reduce<unknown>((from, key) => typeof from === "object" && from !== null && Object.hasOwn(from, key) ? (from as Record<string, unknown>)[key] : undefined, scope);
}

function pathAndFallback(within: string): { readonly path: string; readonly fallback?: string } {
  const [path = "", ...rest] = within.split("??");
  return { path: path.trim(), ...(rest.length ? { fallback: rest.join("??").trim() } : {}) };
}

/** `$event` and the like belong to whatever reads the text later. */
const isLater = (within: string): boolean => within.startsWith("$");

function placeProblem(within: string): string | undefined {
  const { path } = pathAndFallback(within);
  const [root = "", ...keys] = path.split(".");
  if (!ROOTS.includes(root)) return `"{{${within}}}" leads nowhere. It can begin with ${[...ROOTS, "env"].sort().join(", ")}. Write \\{{ for the braces themselves.`;
  if (![root, ...keys].every((key) => KEY.test(key)) || (root === "workspaceId") !== (keys.length === 0)) return `"{{${within}}}" isn't a path, such as {{context.company}}.`;
  return undefined;
}

/** Fill the variables in a text, and leave every other place as it is. A text that is one variable and nothing else becomes the value itself. */
export function fillVariables(text: string, read: (name: string, fallback: string | undefined) => unknown): unknown {
  const valueOf = (within: string | undefined): { readonly value: unknown } | undefined => {
    if (within === undefined || !/^env(?![\w-])/.test(within)) return undefined;
    const { path, fallback } = pathAndFallback(within);
    const name = /^env\.([A-Za-z_]\w*)$/.exec(path)?.[1];
    if (name === undefined) throw new Error(`"{{${within}}}" isn't a variable, such as {{env.MODEL}}.`);
    return { value: read(name, fallback) };
  };
  const [only] = text.matchAll(PLACE);
  if (only?.[0] === text) return (valueOf(only[1]) ?? { value: text }).value;
  return text.replace(PLACE, (written, within?: string) => {
    const found = valueOf(within);
    return found ? asText(found.value) : written;
  });
}

const placesIn = (text: string): string[] => [...text.matchAll(PLACE)].flatMap(([, within]) => within !== undefined && !isLater(within) ? [within] : []);

/** Throws when a place in the text can't lead anywhere. */
export function assertPlaces(value: unknown): void {
  if (typeof value === "string") {
    for (const within of placesIn(value)) {
      const problem = placeProblem(within);
      if (problem) throw new Error(problem);
    }
  } else if (typeof value === "object" && value !== null) Object.values(value).forEach(assertPlaces);
}

/** Whether a value is the same for every agent. */
export function isFixed(value: unknown): boolean {
  if (typeof value === "string") return ![...value.matchAll(PLACE)].some(([, within]) => within === undefined || !isLater(within));
  return typeof value !== "object" || value === null || Object.values(value).every(isFixed);
}

function found(within: string, context: AgentAssemblyContext): unknown {
  const { path, fallback } = pathAndFallback(within);
  const value = readFrom(context, path);
  if (value !== undefined && value !== null && value !== "") return value;
  if (fallback !== undefined) return fallback;
  throw new Error(`Agent "${context.agentId}" has no ${path}. Set it on the agent, or give the text something to say without it: {{${path} ?? …}}.`);
}

const asText = (value: unknown): string => typeof value === "string" ? value : JSON.stringify(value);

export const fillText = (text: string, context: AgentAssemblyContext): string =>
  text.replace(PLACE, (written, within?: string) => within === undefined ? "{{" : isLater(within) ? written : asText(found(within, context)));

/** Fill the texts in data. One that is a single place becomes the value itself, such as a number or a list. */
export function fill<T>(value: T, context: AgentAssemblyContext): T {
  if (typeof value === "string") {
    const [only] = value.matchAll(PLACE);
    if (only?.[1] !== undefined && only[0] === value && !isLater(only[1])) return found(only[1], context) as T;
    return fillText(value, context) as T;
  }
  if (Array.isArray(value)) return value.map((one) => fill(one, context)) as T;
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, fill(one, context)])) as T;
}

const ofAgents = new WeakSet<object>();

/** Note that a resolver asks for nothing but the agent and the conversation that it is in. */
export function ofAgent<T extends (...args: never[]) => unknown>(resolver: T): T {
  ofAgents.add(resolver);
  return resolver;
}

/** Whether a field of a definition can be known without a run: it's a value, or made of what the agent's data says. */
export const isOfAgent = (field: unknown): boolean => typeof field !== "function" || ofAgents.has(field);
