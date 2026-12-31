import type { FoundryFactoriesConfig, FoundryFactoryConfig } from "./factories/environment.js";
import type { FoundryRegistriesConfig, FoundryRegistry } from "./factories/registries.js";

/** Framework-level execution policy. The underlying runner is deliberately private. */
export interface FoundryExecutionConfig {
  /**
   * Where runs execute.
   *
   * - `"process-per-run"` (the default): a new process for each run. A run
   *   that crashes, or never lets go of its thread, touches nothing else. A
   *   run takes about a second to start, and holds a process's memory while it
   *   waits.
   * - `"single-process"`: runs execute in Foundry's own process and share a
   *   few threads. A run starts in milliseconds, and hundreds can wait for
   *   their models at once. Agents' modules are loaded once in each thread, so
   *   what they keep in variables stays between runs.
   */
  readonly mode?: "process-per-run" | "single-process";
  /**
   * With `"single-process"`: the most threads that runs may share. Each uses a
   * core of its own. They start as they are needed. One less than the cores of
   * the machine when left out. With 0, runs share Foundry's own thread, which
   * takes the least memory; a run that computes for long without awaiting
   * holds up the server too, then.
   */
  readonly threads?: number;
  /**
   * With `"single-process"`: agents, by route, whose runs get a process each
   * all the same. For those that compute for long, run code you don't trust,
   * or need `process.chdir()` or signals of their own. One that a factory
   * makes is named `support/desk`, also before that factory is added.
   */
  readonly ownProcess?: ReadonlyArray<string>;
  readonly pollIntervalMs?: number;
  /** @deprecated Station 3 daemon owns idle backoff; retained for source compatibility. */
  readonly idlePollIntervalMs?: number;
  /** Runs at once. 5 when left out, or 100 with `"single-process"`. */
  readonly maxConcurrent?: number;
  readonly maxAttempts?: number;
  readonly retryBackoffMs?: number;
}

/** Where the runs of a runtime execute. */
export type FoundryRunsIn =
  | { readonly mode: "process-per-run" }
  | {
      readonly mode: "single-process";
      /** The most threads that runs share. With 0 they share the server's own. */
      readonly threads: number;
      /** Agents whose runs get a process each all the same. */
      readonly ownProcess: ReadonlyArray<string>;
    };

export interface FoundryBrandingConfig {
  /** Product name shown in the inspector shell. Defaults to Glove Foundry. */
  readonly name?: string;
  /** Compact product relationship shown beneath the name. */
  readonly label?: string;
  /** Browser-title suffix. Defaults to Inspector. */
  readonly descriptor?: string;
  /** Six-digit hexadecimal accent colour. */
  readonly accent?: string;
}

export interface FoundryConfig {
  readonly agentsDir?: string;
  readonly applicationFile?: string;
  readonly server?: {
    readonly host?: string;
    readonly port?: number;
    /** JSON request limit for message-bearing multimodal endpoints. */
    readonly messageBodyBytes?: number;
    /**
     * What becomes of the server after an error that nobody catches and that
     * isn't a run's own, such as one thrown in a timer that a module started.
     *
     * - `"continue"` (the default of `glove foundry dev` and `start`): it is
     *   logged, told as a `runtime.uncaught-error` event and counted in the
     *   health check, and the server goes on. An application connection that
     *   caused it is opened again. Errors while Foundry starts still end it.
     * - `"exit"`: the server ends, as Node does by itself, for whatever runs
     *   it to start it again.
     *
     * A process of yours that starts a `FoundryRuntime` itself keeps doing
     * what it does unless this is set.
     */
    readonly onUncaughtError?: "continue" | "exit";
  };
  readonly execution?: FoundryExecutionConfig;
  readonly observability?: {
    readonly maxEvents?: number;
    /**
     * Record what each model request was sent: system prompt, messages,
     * runtime context and tools, compactly. The inspector's Network and
     * Context views read these. On by default; `false` leaves them out of
     * `/api/events` for systems that must not keep prompts.
     */
    readonly modelRequests?: boolean;
  };
  readonly branding?: FoundryBrandingConfig;
  /**
   * What each factory is given, by its folder in `agentsDir`, such as
   * `{ support: { env: { STORE_TOKEN: process.env.STORE_TOKEN } } }`. It gets
   * nothing else of the environment Foundry runs in.
   */
  readonly factories?: FoundryFactoriesConfig;
  /**
   * Tools, apps, transmissions and the like that any factory can use, by the
   * names that factories point to them with. `./registry/apps/github.app.ts`
   * is `host:github` with `{ host: "./registry" }`. A package is named as it
   * is installed, `{ acme: { from: "@acme/registry", env: { … } } }`.
   */
  readonly registries?: FoundryRegistriesConfig;
  readonly strictFileRoutes?: boolean;
}

type NoUnknownKeys<T, Shape> = T & Record<Exclude<keyof T, keyof Shape>, never>;

type ExactFoundryConfig<T extends FoundryConfig> = NoUnknownKeys<T, FoundryConfig> & {
  readonly server?: T["server"] extends object
    ? NoUnknownKeys<T["server"], NonNullable<FoundryConfig["server"]>>
    : T["server"];
  readonly execution?: T["execution"] extends object
    ? NoUnknownKeys<T["execution"], FoundryExecutionConfig>
    : T["execution"];
  readonly observability?: T["observability"] extends object
    ? NoUnknownKeys<T["observability"], NonNullable<FoundryConfig["observability"]>>
    : T["observability"];
  readonly branding?: T["branding"] extends object
    ? NoUnknownKeys<T["branding"], FoundryBrandingConfig>
    : T["branding"];
  readonly factories?: T["factories"] extends object
    ? { readonly [Folder in keyof T["factories"]]: NoUnknownKeys<T["factories"][Folder], FoundryFactoryConfig> }
    : T["factories"];
  readonly registries?: T["registries"] extends object
    ? { readonly [Name in keyof T["registries"]]: T["registries"][Name] extends string ? T["registries"][Name] : NoUnknownKeys<T["registries"][Name], Exclude<FoundryRegistry, string>> }
    : T["registries"];
};

export function defineConfig<const TConfig extends FoundryConfig>(
  // The first part is there for editors, which show its documentation.
  config: FoundryConfig & ExactFoundryConfig<TConfig>,
): TConfig {
  return Object.freeze({ ...config });
}

const KEYS = {
  agentsDir: true, applicationFile: true, branding: true, execution: true, factories: true, observability: true, registries: true, server: true, strictFileRoutes: true,
} as const satisfies Record<keyof FoundryConfig, true>;
const KEYS_WITHIN = {
  server: { host: true, port: true, messageBodyBytes: true, onUncaughtError: true },
  execution: { mode: true, threads: true, ownProcess: true, pollIntervalMs: true, idlePollIntervalMs: true, maxConcurrent: true, maxAttempts: true, retryBackoffMs: true },
  observability: { maxEvents: true, modelRequests: true },
  branding: { name: true, label: true, descriptor: true, accent: true },
} as const satisfies { readonly [Part in "server" | "execution" | "observability" | "branding"]: Record<keyof NonNullable<FoundryConfig[Part]>, true> };

/** What is in a config and does nothing there. TypeScript says some of it, but nobody has to run it. */
export function unusedInConfig(config: FoundryConfig): string[] {
  const unknown = (given: object | undefined, keys: object, within: string): string[] => Object.keys(given ?? {})
    .filter((key) => !Object.hasOwn(keys, key))
    .map((key) => `${within}${key} is no setting. The settings there are ${Object.keys(keys).join(", ")}.`);
  const { mode, threads, ownProcess } = config.execution ?? {};
  const shared = mode === "single-process" ? [] : Object.entries({ threads, ownProcess }).flatMap(([name, value]) => value === undefined ? [] : [`execution.${name} does nothing without execution.mode: "single-process". Each run has a process of its own.`]);
  return [
    ...unknown(config, KEYS, ""),
    ...Object.entries(KEYS_WITHIN).flatMap(([part, keys]) => unknown(config[part as keyof typeof KEYS_WITHIN], keys, `${part}.`)),
    ...shared,
  ];
}

export const DEFAULT_FOUNDRY_CONFIG = Object.freeze({
  agentsDir: "agents",
  applicationFile: "foundry.application.ts",
  server: { host: "127.0.0.1", port: 4141, onUncaughtError: "continue" },
  execution: {
    pollIntervalMs: 100,
    idlePollIntervalMs: 1_000,
    mode: "process-per-run",
    maxConcurrent: 5,
    maxAttempts: 1,
    retryBackoffMs: 1_000,
  },
  observability: { maxEvents: 10_000 },
  strictFileRoutes: true,
} as const satisfies FoundryConfig);
