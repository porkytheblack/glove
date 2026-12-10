/**
 * One call from a project directory to a working Lether: settings, trust,
 * plugins, hooks, MCP, skills and commands, the code index, language
 * servers, `execute_js` groups and a saved session, wired to each other.
 *
 * Trust decides what may run. Until the user trusts the repository, nothing
 * it names executes: not its hooks or hook modules, its MCP servers, its
 * `.lether/tools`, its language-server binaries or its own `typescript`,
 * the inline commands of its skills and commands, or the hooks and servers
 * of plugins only its settings turn on. Its allow rules, wider modes and
 * `env` are withheld; its deny and ask rules apply from the start.
 */
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { codeExtension } from "../code/extension.js";
import { codeService } from "../code/service.js";
import { pluginContributions } from "../compat/contributions.js";
import { applyShellOutputs, discoverCommands, expandCommand, splitArguments, type CommandEntry } from "../compat/commands.js";
import { compatExtension, type CompatExtension } from "../compat/extension.js";
import type { Origin } from "../compat/files.js";
import { enabledPlugins } from "../compat/plugins.js";
import { appendLocalRule } from "../config/local.js";
import { resolveProject, type ResolvedProject } from "../config/project.js";
import { loadSettings, type ModelRole, type SettingsInput } from "../config/settings.js";
import { TrustStore, describeTrust, projectSurface, type TrustExtras, type TrustStatus } from "../config/trust.js";
import type { AgentKind, LetherExtension } from "../extension.js";
import { Gateway } from "../gateway.js";
import { BUILT_IN_AGENTS, createLether, type Lether, type ModelChoice } from "../lether.js";
import { manifestLocator, type PackageLocator } from "../location.js";
import { diagnosticsExtension } from "../lsp/diagnostics.js";
import { mcpExtension, type McpExtension } from "../mcp/extension.js";
import { replExtension } from "../repl/extension.js";
import type { Approver, Asker } from "../session.js";
import { openSession, type Interruption, type OpenedSession } from "../store/open.js";
import { shellTool } from "../tools.js";
import { workbenchExtension } from "../workbench/extension.js";
import { redactSecrets } from "../workbench/secrets.js";
import { renderDoctor } from "./doctor.js";
import { registerGroups } from "./groups.js";
import { pluginChoices, pluginHooks, pluginServers, repositoryPlugins, settingsServers } from "./plugins.js";
import { sharedSemantic, type SharedSemantic } from "./semantic.js";

export interface AssembleOptions {
  root: string;
  /** The user's home: settings, trust, plugins and saved sessions live under it. Default: the real one. */
  home?: string;
  /** What MCP definitions expand `${VAR}` against, and where LETHER_MANAGED_SETTINGS and PATH are read. Default: process.env. */
  env?: Record<string, string | undefined>;
  /** The lead model, used when the settings name none or name one `resolveModel` does not know. */
  model: ModelChoice;
  /** A model for a name the settings give a role (`models.explore: "small"`). Unknown names are reported, not fatal. */
  resolveModel?: (name: string) => ModelChoice | undefined;
  /** Command-line settings, the nearest level. */
  flags?: SettingsInput;
  /** "new" (default), "latest", or a session id. */
  session?: "new" | "latest" | (string & {});
  /** Save the session to disk. Default true. */
  persist?: boolean;
  approve?: Approver;
  ask?: Asker;
  /** The most model calls one turn may make (Lether's default otherwise). */
  maxTurns?: number;
  /** The lead model adapter's output-token limit, for Lether's `outputLimit`: see `LetherOptions.outputLimit`. */
  outputLimit?: number;
  /** Waits before each further attempt at a model request whose transport failed: see `LetherOptions.modelRetryWaitsMs`. */
  modelRetryWaitsMs?: readonly number[];
  /** Mask values of credential-named environment variables in tool output, events and stored sessions. Default true. */
  redactEnvironment?: boolean;
  /** The lead model takes images, so `read` shows it images: see `LetherOptions.vision`. Default: the settings' `vision`, else false. */
  vision?: boolean;
  /** Model names (as the settings' `models` give them) whose models take images: see `LetherOptions.visionModels`. */
  visionModels?: ReadonlyArray<string>;
  /** Images a thread is shown before anything changes: see `SessionOptions.imageAllowance`. */
  imageAllowance?: number;
  /**
   * "prompt" (default): use the stored decision, and ask `onTrust` when the
   * project is untrusted or changed. "trusted" trusts the project for this
   * session only, writing nothing. "untrusted" withholds it whatever is stored.
   */
  trust?: "prompt" | "trusted" | "untrusted";
  /** Asked once when the project wants to run something it was not trusted for. True stores the trust. */
  onTrust?: (status: TrustStatus, describe: string) => Promise<boolean>;
  /** Language servers and the TypeScript service for the code tool and edit diagnostics. Default true. */
  semantic?: boolean;
  /** Watch the checkout for changes made outside Lether. Default true. */
  watch?: boolean;
  /** More extensions, after the assembled ones. */
  extensions?: LetherExtension[];
  /** The workbench's state directory (logs, private index). */
  stateDir?: string;
}

/** A command a user can type: a skill, a command file, or an MCP server's prompt. */
export interface AssembledCommand {
  /** Without the slash. */
  name: string;
  description: string;
  argumentHint?: string;
  kind: "skill" | "command" | "mcp-prompt";
  /** project, user, plugin (with its name), or the MCP server. */
  source: string;
}

export interface Expansion {
  /** The text to give `Lether.run`. Empty when `error` is set. */
  prompt: string;
  /** Inline commands left unrun: the source is not trusted, or the rules refused them. */
  notRun: string[];
  /** Why the command could not be expanded (a missing argument, a server error). */
  error?: string;
}

export interface Assembled {
  lether: Lether;
  /** Absent with `persist: false`. */
  sessionId?: string;
  /** Set when the session's last run stopped in the middle of a turn. */
  interrupted?: Interruption;
  project: ResolvedProject;
  trust: TrustStatus;
  /** Everything that was not loaded or not usable, and why. Grows while the session runs (hooks registered in setup). */
  problems: string[];
  commands(): AssembledCommand[];
  /** Expand `/name args` into a prompt; undefined when the text names no command. */
  expand(input: string): Promise<Expansion | undefined>;
  /** Write an allow rule to `.lether/settings.local.json` and apply it to this session at once. */
  alwaysAllow(rule: string): { ok: boolean; error?: string };
  /** A report of what was loaded, from where, and what was not. */
  doctor(): Promise<string>;
  /** Stop everything that was started. Safe to call more than once. */
  dispose(): Promise<void>;
}

const ROLE_AGENTS: Partial<Record<ModelRole, string>> = { explore: "explore", verifier: "verifier" };

/** A store that answers for this session only: trusted or untrusted whatever was stored, writing nothing. */
class FixedTrust extends TrustStore {
  constructor(home: string, private readonly state: "trusted" | "untrusted") {
    super({ home });
  }

  override status(root: string, extras?: TrustExtras): TrustStatus {
    const status = super.status(root, extras);
    return { ...status, state: this.state, changes: { added: [], changed: [], removed: [] } };
  }
}

function realRoot(root: string): string {
  try { return realpathSync(resolve(root)); } catch { return resolve(root); }
}

export async function assemble(options: AssembleOptions): Promise<Assembled> {
  const root = realRoot(options.root);
  const home = options.home ?? homedir();
  const env = options.env ?? process.env;
  const managedPath = env.LETHER_MANAGED_SETTINGS;
  const problems: string[] = [];

  // Which plugins are on is needed before trust: their hooks and servers are part of what is trusted.
  // Read untrusted: only `enabledPlugins` is used here, and it is not something trust withholds.
  const early = loadSettings({ root, home, ...(managedPath ? { managedPath } : {}), ...(options.flags ? { flags: options.flags } : {}) });
  const { choices, levels } = pluginChoices(early);
  const plugins = await enabledPlugins({ home, project: choices });
  const fromRepository = repositoryPlugins(plugins, levels);
  const contributions = await pluginContributions({ home, root, plugins });
  problems.push(...contributions.warnings);
  const extraHooks = pluginHooks(contributions, fromRepository);
  const servers = pluginServers(contributions);
  const extras: TrustExtras = {
    hooks: extraHooks.filter((entry) => entry.fromProject).map((entry) => ({ source: entry.source, config: entry.config })),
    mcpServers: servers.flat,
    plugins: plugins.map((plugin) => plugin.name),
  };

  const store = new TrustStore({ home });
  const mode = options.trust ?? "prompt";
  if (mode === "prompt") {
    // Trust exactly what the person was shown: if the project changed while the question was
    // open, it is not trusted as it now is; the new state is asked about (a few times at most).
    let status = store.status(root, extras);
    for (let asked = 0; status.state !== "trusted" && options.onTrust; asked++) {
      if (asked === 3) { problems.push("The project kept changing while you were asked to trust it; it was not trusted."); break; }
      if (!(await options.onTrust(status, describeTrust(status)))) break;
      status = store.trust(root, extras, { fingerprint: status.fingerprint });
    }
  }
  const project = resolveProject({
    root, home, env, extraHooks,
    ...(managedPath ? { managedPath } : {}),
    ...(options.flags ? { flags: options.flags } : {}),
    extraMcpServers: extras.mcpServers!, extraPlugins: extras.plugins!,
    trust: mode === "prompt" ? store : new FixedTrust(home, mode),
  });
  // One list: the config extension adds to it while hooks register.
  project.problems.push(...problems);
  const allProblems = project.problems;
  allProblems.push(...project.settings.notes, ...project.instructions.notes);
  const trust = project.trust;
  const trusted = trust.state === "trusted";
  const settings = project.settings.settings;

  // MCP: a server the repository names runs only when its exact definition was trusted.
  const trustedServers = new Set(trust.items.filter((item) => item.kind === "mcp-server").map((item) => item.hash));
  const approved = (entry: { hash: string }) => trusted && trustedServers.has(entry.hash);

  // Project tools are imported after this point; one edited since trust was given is not.
  const trustedTools = new Map(trust.items.filter((item) => item.kind === "tool-file").map((item) => [item.name, item.hash]));
  const toolsUnchanged = (): boolean => {
    const now = projectSurface(root, extras).items.filter((item) => item.kind === "tool-file");
    const same = now.length === trustedTools.size && now.every((item) => trustedTools.get(item.name) === item.hash);
    if (!same) allProblems.push("Files in .lether/tools changed since the project was trusted; they were not loaded. Trust the project again to load them.");
    return same;
  };
  const compatTrust = (origin: Origin): boolean => {
    if (origin.scope === "user") return true;
    if (origin.scope === "plugin") return trusted || !fromRepository.has(origin.plugin ?? "");
    if (!trusted) return false;
    return origin.dir.replace(/\\/g, "/").endsWith(".lether/tools") ? toolsUnchanged() : true;
  };

  // Models: the lead replaces the default; other roles become names a thread can be started on.
  let lead: ModelChoice = options.model;
  const models: Record<string, ModelChoice> = {};
  const agents: Record<string, AgentKind> = {};
  const roleModels: { compact?: string; plan?: string } = {};
  for (const [role, name] of Object.entries(settings.models) as Array<[ModelRole, string]>) {
    const choice = options.resolveModel?.(name);
    if (!choice) {
      allProblems.push(`models.${role} names ${name}, which is not a model this host knows; the ${role === "lead" ? "default model" : "lead model"} is used instead.`);
      continue;
    }
    if (role === "lead") { lead = choice; continue; }
    models[name] = choice;
    if (role === "compact" || role === "plan") roleModels[role] = name;
    const kind = ROLE_AGENTS[role];
    if (kind) agents[kind] = { ...BUILT_IN_AGENTS[kind]!, model: name };
  }

  let opened: OpenedSession | undefined;
  if (options.persist !== false) opened = await openSession({ root, home, ...(options.session ? { session: options.session } : {}) });

  let semantic: SharedSemantic | undefined;
  let lether: Lether | undefined;
  try {
    if (options.semantic !== false) semantic = sharedSemantic({ root, trusted, ...(env.PATH !== undefined ? { path: env.PATH } : {}) });
    const compat: CompatExtension = compatExtension({
      root, home, plugins, project: choices, trusted: compatTrust, toolHashes: trustedTools,
      onWarning: (warning) => allProblems.push(warning),
    });
    const mcp: McpExtension = mcpExtension({
      root, home, env,
      extraServers: [...settingsServers(project.settings), ...servers.groups],
      approved,
    });
    const repl = replExtension();

    const core: LetherExtension = {
      name: "assemble",
      setup(session) {
        // Settings env reaches every command, verify's included. Project values are only here when trusted.
        Object.assign(session.workbench.baseEnv, settings.env);
      },
      agents,
      async dispose() {
        await semantic?.dispose();
      },
    };
    const wiring: LetherExtension = {
      name: "assemble-groups",
      async setup(session) {
        allProblems.push(...mcp.catalogue().problems);
        for (const view of mcp.servers()) if (view.state === "failed" || view.state === "invalid") allProblems.push(view.reason ?? `MCP server ${view.entry.name} is ${view.state}.`);
        allProblems.push(...(await registerGroups(repl, session, { code: codeService(session), mcp })));
      },
    };

    /*
     * Order, and why:
     * 1. persistence: its `store` is the first one offered, and it wins; it is
     *    disposed last, so it saves after everything else has stopped.
     * 2. config: hooks register first, so every later setup and every tool
     *    call already runs under them.
     * 3. workbench: the watcher and jobs exist before anything uses them.
     * 4. assemble: the settings env on the workbench before any command;
     *    role-model thread kinds before compat, whose agent files then win
     *    on a clash; it owns the semantic provider, and being earlier than
     *    code and diagnostics it is disposed after both have stopped using it.
     * 5. code, 6. diagnostics: diagnostics' edit hook runs after code's impact hook.
     * 7. compat: skills, agent files and project tools.
     * 8. mcp: servers start in its setup, before the groups read their tools.
     * 9. repl, 10. assemble-groups: the code and MCP groups are registered
     *    once code and mcp are set up.
     * Then the caller's extensions.
     */
    const extensions: LetherExtension[] = [
      ...(opened ? [opened.extension] : []),
      project.extension,
      workbenchExtension({ ...(options.watch !== undefined ? { watch: options.watch } : {}) }),
      core,
      codeExtension({ ...(semantic ? { semantic: semantic.shared } : {}), disposeSemantic: false }),
      ...(semantic ? [diagnosticsExtension(semantic.shared)] : []),
      compat,
      mcp,
      repl,
      wiring,
      ...(options.extensions ?? []),
    ];

    const packages: PackageLocator = {
      async packageFor(path) {
        const info = lether ? await codeService(lether.session).packageFor(path).catch(() => undefined) : undefined;
        return info?.dir ?? manifestLocator(root).packageFor(path);
      },
      async describe(dir) {
        if (!lether) return undefined;
        const info = await codeService(lether.session).packageFor(dir).catch(() => undefined);
        return info && info.dir === dir ? { ...(info.name ? { name: info.name } : {}), checks: { ...info.checks }, runIn: info.runIn } : undefined;
      },
    };

    const options_ = project.options;
    lether = createLether({
      root,
      ...(options.stateDir ? { stateDir: options.stateDir } : {}),
      model: lead,
      ...(Object.keys(models).length ? { models } : {}),
      ...(Object.keys(roleModels).length ? { roleModels } : {}),
      ...(options_.rules ? { rules: options_.rules } : {}),
      ...(options_.readRoots ? { readRoots: options_.readRoots } : {}),
      ...(options_.mode ? { mode: options_.mode } : {}),
      ...(options_.checks ? { checks: options_.checks } : {}),
      ...(options_.gate ? { gate: options_.gate } : {}),
      ...(options_.threads ? { threads: options_.threads } : {}),
      ...(options_.instructions ? { instructions: options_.instructions } : {}),
      ...(options.approve ? { approve: options.approve } : {}),
      ...(options.ask ? { ask: options.ask } : {}),
      ...(options.maxTurns !== undefined ? { maxTurns: options.maxTurns } : {}),
      ...(options.outputLimit !== undefined ? { outputLimit: options.outputLimit } : {}),
      ...(options.modelRetryWaitsMs !== undefined ? { modelRetryWaitsMs: options.modelRetryWaitsMs } : {}),
      // The caller's word (a command-line flag) over the settings' `vision`.
      ...((options.vision ?? settings.vision) !== undefined ? { vision: options.vision ?? settings.vision } : {}),
      ...(options.visionModels?.length ? { visionModels: options.visionModels } : {}),
      ...(options.imageAllowance !== undefined ? { imageAllowance: options.imageAllowance } : {}),
      ...(opened?.restore ? { restore: opened.restore } : {}),
      redact: redactSecrets,
      ...(options.redactEnvironment === false ? { redactEnvironment: false } : {}),
      packages,
      extensions,
    });
    await lether.ready();

    const built = lether;
    // Read again on each expansion, so a command file added during the session is found.
    const commandList = async (report = false): Promise<CommandEntry[]> => {
      const skills = compat.state()?.skills?.skills;
      const found = await discoverCommands({ root, home, plugins, ...(skills ? { skills } : {}) });
      if (report) allProblems.push(...found.warnings);
      return found.commands;
    };
    let commands = await commandList(true);

    let disposing: Promise<void> | undefined;
    const assembled: Assembled = {
      lether: built,
      ...(opened ? { sessionId: opened.sessionId } : {}),
      ...(opened?.interrupted ? { interrupted: opened.interrupted } : {}),
      project,
      trust,
      problems: allProblems,

      commands() {
        const out: AssembledCommand[] = commands.map((entry) => ({
          name: entry.name, description: entry.description, kind: entry.kind,
          source: entry.origin.scope === "plugin" ? `plugin ${entry.origin.plugin}` : entry.origin.scope,
          ...(entry.argumentHint ? { argumentHint: entry.argumentHint } : {}),
        }));
        for (const prompt of mcp.prompts()) {
          out.push({
            name: prompt.command.slice(1), description: prompt.description ?? `Prompt ${prompt.prompt} of the MCP server ${prompt.server}.`,
            kind: "mcp-prompt", source: prompt.server,
            ...(prompt.arguments.length ? { argumentHint: prompt.arguments.map((argument) => (argument.required ? `<${argument.name}>` : `[${argument.name}]`)).join(" ") } : {}),
          });
        }
        return out;
      },

      async expand(input) {
        const name = /^\s*\/(\S+)/.exec(input)?.[1];
        if (!name) return undefined;
        const prompt = mcp.prompts().find((candidate) => candidate.command === `/${name}`);
        if (prompt) {
          const raw = input.trim().slice(name.length + 1).trim();
          const values = prompt.arguments.length === 1 ? (raw ? [raw] : []) : splitArguments(raw);
          const args: Record<string, string> = {};
          prompt.arguments.forEach((argument, index) => { if (values[index] !== undefined) args[argument.name] = values[index]!; });
          const missing = prompt.arguments.filter((argument) => argument.required && args[argument.name] === undefined).map((argument) => argument.name);
          if (missing.length) return { prompt: "", notRun: [], error: `/${name} needs ${missing.join(", ")}: /${name} ${prompt.arguments.map((argument) => `<${argument.name}>`).join(" ")}` };
          const result = await mcp.getPrompt(prompt.command, args);
          return result.ok ? { prompt: result.text, notRun: [] } : { prompt: "", notRun: [], error: result.text };
        }
        commands = await commandList();
        const expansion = await expandCommand(input, { root, home, plugins, commands, trusted: compatTrust });
        if (!expansion) return undefined;
        const notRun = [...expansion.notRun];
        const outputs: Record<string, string> = {};
        if (expansion.shell.length) {
          // The command's own shell lines pass the gateway like the model's: hooks, rules, approval.
          const { session } = built;
          const shell = new Gateway(session, session.root).fold(shellTool(session, session.root));
          for (const request of expansion.shell) {
            const result = await shell.do({ command: request.command }, undefined as never, undefined as never);
            if (result.status === "success") outputs[request.id] = String(result.data ?? "");
            else {
              notRun.push(request.command);
              outputs[request.id] = `(not run: ${result.message ?? "refused"})`;
            }
          }
        }
        return { prompt: applyShellOutputs(expansion, outputs), notRun };
      },

      alwaysAllow(rule) {
        const written = appendLocalRule(root, "allow", rule, { trust: store, extras });
        if (!written.ok) return { ok: false, ...(written.error ? { error: written.error } : {}) };
        // The user's own answer: it applies now, even where the file's allow rules wait for trust next time.
        built.session.policy.addAllow(rule.trim());
        return { ok: true };
      },

      doctor: () => renderDoctor({
        root, home, lether: built, project, trust, mcp, compat, semantic, choices,
        commands: assembled.commands(), problems: allProblems,
        ...(opened ? { sessionId: opened.sessionId } : {}),
        ...(opened?.interrupted ? { interrupted: opened.interrupted } : {}),
        models: { ...settings.models },
      }),

      dispose() {
        disposing ??= built.dispose();
        return disposing;
      },
    };
    return assembled;
  } catch (cause) {
    if (lether) await lether.dispose().catch(() => undefined);
    else {
      await semantic?.dispose().catch(() => undefined);
      opened?.close();
    }
    throw cause;
  }
}
