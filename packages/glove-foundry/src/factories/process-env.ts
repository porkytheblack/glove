// Whose environment code finds in `process.env`. A factory's code finds what
// the factory was given, that of a registry from elsewhere what the registry
// was given, and the host's code finds the host's, also when all of them are
// at work in one process. This keeps them apart; it doesn't lock a factory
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

export const everybodyHas = (name: string): boolean => EVERYBODYS.test(name);

/** The process's own environment, once `process.env` shows whichever is meant. */
let own: Environment | undefined;
/** The host's, in a process that is a factory's. Everywhere else the process's own is the host's. */
let hosts: Environment | undefined;
/** Undefined in the store is the process's own. */
const shown = new AsyncLocalStorage<Environment | undefined>();
const now = (): Environment => shown.getStore() ?? own!;

/** Show whichever is meant in `process.env` from now on. */
export function separate(): Environment {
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
  const made = Object.assign(Object.fromEntries(Object.entries(all).filter(([name]) => everybodyHas(name))), given) as Environment;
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

/** Do something as the host with these variables as well: for its agent that has a worker of a factory's. */
export function asHostWith<T>(given: GivenVariables, act: () => T): T {
  const environment = environments.get(given) ?? { ...hosts ?? separate(), ...given };
  environments.set(given, environment);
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

/** Whoever has definitions: a factory, or a registry, which lends them to factories. */
export interface Owner {
  /** What its code finds. The host's environment when left out. */
  readonly given?: GivenVariables;
  readonly lends: boolean;
}

/** The project's own registries. */
export const HOST: Owner = { lends: true };

/** A registry whose code finds these variables and no others. One without a value counts as not set. */
export const lenderWith = (env: Readonly<Record<string, unknown>>): Owner =>
  ({ lends: true, given: Object.fromEntries(Object.entries(env).flatMap(([name, value]) => value === undefined || value === "" ? [] : [[name, String(value)]])) });

const owners = new WeakMap<object, Owner>();

/** Note whose code a definition is. What a registry lends stays the registry's. */
export function belongs(value: object, owner: Owner): void {
  if (!owners.get(value)?.lends) owners.set(value, owner);
}

/** The registry that lends this. Undefined for what is a factory's own, and for code that no factory has to do with. */
export function lenderOf(value: object): Owner | undefined {
  const owner = owners.get(value);
  return owner?.lends ? owner : undefined;
}

/** Do something as the code of a registry. */
export function asLent<T>({ given }: Owner, act: () => T): T {
  return given ? asFactory(given, act) : asHost(act);
}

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
  if (owner.lends) return asLent(owner, act);
  // In a factory's own run, everything is the factory's that nobody lends to it.
  return hosts ? act() : asFactory(owner.given!, act);
}

// ─── What is lent to a factory's run ─────────────────────────────────────────
//
// By the host when nothing else is said, and otherwise by a registry.

/** Without a second environment in this process, there is nothing to keep apart. */
const isSame = ({ given }: Owner): boolean => !own && !given;

/** An effect of a lender's, for a program that runs as somebody else. */
export function hostedEffect<A, E>(effect: Effect.Effect<A, E, never>, lender = HOST): Effect.Effect<A, E, never> {
  if (isSame(lender)) return effect;
  return Effect.flatten(Effect.promise((signal) => asLent(lender, () => Effect.runPromiseExit(effect, { signal }))));
}

/** What it calls back is whoever's who called it. */
const comingBack = (value: unknown): unknown => typeof value === "function" ? AsyncLocalStorage.bind(value as (...args: unknown[]) => unknown) : value;

const functions = new WeakMap<Owner, WeakMap<object, unknown>>();

/** A function of a lender's that a factory's run may call. It works in the environment of the lender. */
export function hostedFunction<T extends (...args: any[]) => unknown>(act: T, lender = HOST): T {
  if (isSame(lender)) return act;
  const ofLender = functions.get(lender) ?? new WeakMap<object, unknown>();
  functions.set(lender, ofLender);
  const known = ofLender.get(act);
  if (known) return known as T;
  const made = function (this: unknown, ...args: unknown[]): unknown {
    const theirs = args.map(comingBack);
    const result = asLent(lender, () => Reflect.apply(act, this, theirs));
    return Effect.isEffect(result) ? hostedEffect(result as Effect.Effect<unknown, unknown, never>, lender) : result;
  } as T;
  ofLender.set(act, made);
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

/** The functions of a plain definition, such as a tool, as the lender's. */
export function hostedFields<T extends object>(value: T, lender = HOST): T {
  if (isSame(lender)) return value;
  const fields = Object.entries(value).flatMap(([name, field]) => typeof field === "function" && !Schema.isSchema(field) ? [[name, hostedFunction(field as () => unknown, lender)]] : []);
  return { ...value, ...Object.fromEntries(fields) as object };
}

/** What the host's application has for a factory's run: its stores, and its functions. The host's own runs have it as it is. */
export function hostedApplication<T extends object>(application: T): T {
  if (!own || now() === (hosts ?? own)) return application;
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
