// Whose environment code finds in `process.env`. A factory's code finds what
// the factory was given, and the host's code finds the host's, also when both
// are at work in one process. This keeps them apart; it doesn't lock a factory
// in, whose code runs as the same user and can read what that user can.

import { AsyncLocalStorage } from "node:async_hooks";
import { syncBuiltinESMExports } from "node:module";
import { Effect, Schema } from "effect";

type Environment = Record<string, string | undefined>;
export type GivenVariables = Readonly<Record<string, string>>;

/** What a run finds the values of all factories in. It takes this away before anybody's code is loaded. */
export const FOUNDRY_FACTORIES_ENV = "GLOVE_FOUNDRY_FACTORIES";

/** What any program needs to start others and to reach the network, and Foundry's own. */
const EVERYBODYS = /^(?!GLOVE_FOUNDRY_FACTORIES$)(PATH|PATHEXT|HOME|USER|LOGNAME|SHELL|LANG|LANGUAGE|LC_\w+|TZ|TMPDIR|TMP|TEMP|PWD|HOSTNAME|TERM|COLORTERM|NO_COLOR|FORCE_COLOR|XDG_\w+|NODE_ENV|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|SSL_CERT_DIR|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|PROGRAMDATA|GLOVE_FOUNDRY_\w+|(__)?STATION_(SIGNAL_\w+|RUN_\w+|TSX))$/i;

/** The process's own environment, once `process.env` shows whichever is meant. */
let own: Environment | undefined;
/** The host's, in a process that is a factory's. Everywhere else the process's own is the host's. */
let hosts: Environment | undefined;
/** Undefined in the store is the process's own. */
const shown = new AsyncLocalStorage<Environment | undefined>();
const now = (): Environment => shown.getStore() ?? own!;

function separate(): Environment {
  if (own) return own;
  own = process.env;
  process.env = new Proxy({}, {
    get: (_, name) => Reflect.get(now(), name) as string | undefined,
    has: (_, name) => Reflect.has(now(), name),
    set: (_, name, value) => Reflect.set(now(), name, now() === own ? value : String(value)),
    deleteProperty: (_, name) => Reflect.deleteProperty(now(), name),
    ownKeys: () => Reflect.ownKeys(now()),
    getOwnPropertyDescriptor: (_, name) => Object.hasOwn(now(), name) ? { value: Reflect.get(now(), name), writable: true, enumerable: true, configurable: true } : undefined,
    defineProperty: (_, name, { value }) => Reflect.set(now(), name, String(value)),
  }) as NodeJS.ProcessEnv;
  // For `import { env } from "node:process"`.
  syncBuiltinESMExports();
  return own;
}

const environments = new WeakMap<GivenVariables, Environment>();

/** What a factory's code finds: what the factory was given, and what everybody has. */
function environmentWith(given: GivenVariables): Environment {
  const known = environments.get(given);
  if (known) return known;
  const all = hosts ?? separate();
  const made = Object.assign(Object.fromEntries(Object.entries(all).filter(([name]) => EVERYBODYS.test(name))), given) as Environment;
  environments.set(given, made);
  return made;
}

/** The host's own environment, whoever asks. */
export const environmentOfHost = (): Readonly<Environment> => hosts ?? own ?? process.env;

/** Do something as the code of a factory with these variables. */
export function asFactory<T>(given: GivenVariables, act: () => T): T {
  const environment = environmentWith(given);
  return shown.run(environment, act);
}

/** Do something as the host, wherever this is. */
export function asHost<T>(act: () => T): T {
  return own ? shown.run(hosts, act) : act();
}

/** Make this process a factory's: the run of one of its agents. What is the host's goes on with `asHost`. */
export function becomeFactory(given: GivenVariables): void {
  const process = separate();
  hosts = { ...process };
  const environment = environmentWith(given);
  // Also for what doesn't ask `process.env`, such as a new worker thread.
  for (const name of Object.keys(process)) if (!Object.hasOwn(environment, name)) delete process[name];
  Object.assign(process, environment);
  environments.set(given, process);
}

// ─── Whose a definition is ───────────────────────────────────────────────────

const HOST = Symbol("host");
const owners = new WeakMap<object, GivenVariables | typeof HOST>();

/** Note whose code a definition is: a factory's with these variables, or the host's. What the host offers stays the host's. */
export function belongs(value: object, owner: GivenVariables | "host"): void {
  if (owner === "host") owners.set(value, HOST);
  else if (owners.get(value) !== HOST) owners.set(value, owner);
}

export const isHosts = (value: object): boolean => owners.get(value) === HOST;

/** A definition that is made from another one belongs to the same. */
export function belongsWith<T extends object>(value: T, origin: object): T {
  const owner = owners.get(origin);
  if (owner) owners.set(value, owner);
  return value;
}

/** Do something with a definition's code in the environment that it belongs to. The first of these that somebody owns says which. */
export function asOwnerOf<T>(definitions: ReadonlyArray<object | undefined>, act: () => T): T {
  const owner = definitions.map((one) => one && owners.get(one)).find((one) => one !== undefined);
  if (owner === undefined) return act();
  // In a factory's own run, everything is the factory's that isn't the host's.
  return owner === HOST ? asHost(act) : hosts ? act() : asFactory(owner, act);
}

// ─── What the host lends to a factory's run ──────────────────────────────────

/** An effect of the host's, for a program that runs as somebody else. */
export function hostedEffect<A, E>(effect: Effect.Effect<A, E, never>): Effect.Effect<A, E, never> {
  if (!own) return effect;
  return Effect.flatten(Effect.promise((signal) => asHost(() => Effect.runPromiseExit(effect, { signal }))));
}

/** What it calls back is whoever's who called it. */
const comingBack = (value: unknown): unknown => typeof value === "function" ? AsyncLocalStorage.bind(value as (...args: unknown[]) => unknown) : value;

const functions = new WeakMap<object, unknown>();

/** A function of the host's that a factory's run may call. It works in the host's environment. */
export function hostedFunction<T extends (...args: any[]) => unknown>(act: T): T {
  if (!own) return act;
  const known = functions.get(act);
  if (known) return known as T;
  const made = function (this: unknown, ...args: unknown[]): unknown {
    const theirs = args.map(comingBack);
    const result = asHost(() => Reflect.apply(act, this, theirs));
    return Effect.isEffect(result) ? hostedEffect(result as Effect.Effect<unknown, unknown, never>) : result;
  } as T;
  functions.set(act, made);
  return made;
}

/** An object of the host's whose methods a factory's run may call. */
export function hosted<T extends object>(value: T): T {
  if (!own) return value;
  const methods = new Map<PropertyKey, { readonly of: unknown; readonly hosted: unknown }>();
  // The proxy stands on an object of its own: a frozen one would have to be shown as it is.
  return new Proxy(Object.create(Object.getPrototypeOf(value) as object | null) as T, {
    get: (_, name) => {
      const found = Reflect.get(value, name, value) as unknown;
      if (typeof found !== "function" || name === "constructor") return found;
      if (methods.get(name)?.of !== found) methods.set(name, { of: found, hosted: hostedFunction((...args: unknown[]) => Reflect.apply(found, value, args)) });
      return methods.get(name)!.hosted;
    },
    set: (_, name, next) => Reflect.set(value, name, next, value),
    has: (_, name) => Reflect.has(value, name),
    ownKeys: () => Reflect.ownKeys(value),
    getOwnPropertyDescriptor: (_, name) => {
      const found = Object.getOwnPropertyDescriptor(value, name);
      return found && { value: Reflect.get(value, name, value) as unknown, enumerable: found.enumerable ?? false, writable: true, configurable: true };
    },
  });
}

/** The functions of a plain definition, such as a tool, as the host's. */
export function hostedFields<T extends object>(value: T): T {
  if (!own) return value;
  const fields = Object.entries(value).flatMap(([name, field]) => typeof field === "function" && !Schema.isSchema(field) ? [[name, hostedFunction(field as () => unknown)]] : []);
  return { ...value, ...Object.fromEntries(fields) as object };
}

/** What the host's application has for a factory's run: its stores, and its functions. */
export function hostedApplication<T extends object>(application: T): T {
  if (!own) return application;
  const lend = (value: unknown): unknown => typeof value === "function" ? hostedFunction(value as () => unknown) : value !== null && typeof value === "object" && !Array.isArray(value) ? hosted(value) : value;
  const { terminals, ...others } = hostedFields(application) as { terminals?: object };
  const opened = (["conversationStore", "toolCallIds"] as const).flatMap((name) => {
    const open = (others as Record<string, unknown>)[name];
    return typeof open === "function" ? [[name, async (...args: unknown[]) => lend(await open(...args))]] : [];
  });
  return {
    ...others,
    ...Object.fromEntries((["data", "caches", "accountSessions"] as const).flatMap((name) => name in others ? [[name, lend((others as Record<string, unknown>)[name])]] : [])) as object,
    ...Object.fromEntries(opened) as object,
    ...(terminals ? { terminals: Object.fromEntries(Object.entries(terminals).map(([name, value]) => [name, lend(value)])) } : {}),
  } as T;
}
