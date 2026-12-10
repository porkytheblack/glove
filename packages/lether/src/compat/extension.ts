/**
 * The compatibility layer as Lether extensions: skills through core's
 * `glove_read_skill` with Lether's reader, thread kinds from subagent
 * files, and trusted project-local tools.
 */
import { READ_SKILL_TOOL_NAME, createReadSkillTool, type GloveFoldArgs, type IGloveBuilder } from "glove-core";
import type { LetherExtension } from "../extension.js";
import { matchPath, type CallKind } from "../permissions.js";
import type { Session } from "../session.js";
import { loadAgentFiles, type AgentFileSet } from "./agents.js";
import type { Trust } from "./files.js";
import { enabledPlugins, type InstalledPlugin } from "./plugins.js";
import { loadProjectTools, type ProjectToolSet } from "./project-tools.js";
import { LetherSkillReader, discoverSkills, pathSkillsBlock, type SkillSet } from "./skills.js";

export interface CompatOptions {
  /** The project root. Default: the session's. */
  root?: string;
  /** The user's home directory. Required so that nothing reads the real one by accident. */
  home: string;
  /** Plugins to include. Default: those enabled in `<home>/.lether/plugins/state.json`, changed by `project`. */
  plugins?: ReadonlyArray<InstalledPlugin>;
  /** The project's plugin choices from its settings. */
  project?: Record<string, boolean> | ReadonlyArray<string>;
  /** Whether repository-provided code may run: here, project-local tools. Default: no. */
  trusted?: Trust;
  /**
   * The trusted sha256 of each `.lether/tools` file, by path relative to the
   * root. When given, a tool file is imported only if it still has that hash.
   */
  toolHashes?: ReadonlyMap<string, string>;
  /** Token budget for the skill listing. */
  listingBudgetTokens?: number;
  /** Claude Code model names to Lether's model keys, for subagent files. */
  models?: Record<string, string>;
  /** Told about every clash and unreadable file once, at setup. */
  onWarning?: (message: string) => void;
}

export interface CompatState {
  plugins: InstalledPlugin[];
  skills?: SkillSet;
  reader?: LetherSkillReader;
  agents?: AgentFileSet;
  tools?: ProjectToolSet;
  warnings: string[];
}

export type CompatExtension = LetherExtension & {
  /** What setup found; undefined before it ran. */
  state(): CompatState | undefined;
};

const SKILL_SUFFIX = [
  "A skill's bundled files are read by passing their path inside the skill as section, such as references/api.md.",
  "Scripts are never shown: run them with the shell tool from the skill's path.",
].join(" ");

/**
 * The kind of the tools this layer mounts: reading a skill is a read in
 * every mode. The extension declares this itself; the function remains for
 * callers that classify tools in one place.
 */
export function compatKindOf(fallback?: (tool: string) => CallKind): (tool: string) => CallKind {
  return (tool) => (tool === READ_SKILL_TOOL_NAME ? "read" : fallback?.(tool) ?? "other");
}

function existingTools(builder: IGloveBuilder): Set<string> {
  // The builder is a Glove; its registered tools are readable even before build.
  const tools = (builder as unknown as { tools?: ReadonlyArray<{ name: string }> }).tools ?? [];
  return new Set(tools.map((tool) => tool.name));
}

/** One extension for skills, subagent files and project tools; switch parts off with the flags. */
export function compatExtension(options: CompatOptions & { name?: string; skills?: boolean; agents?: boolean; tools?: boolean }): CompatExtension {
  const want = { skills: options.skills ?? true, agents: options.agents ?? true, tools: options.tools ?? true };
  let state: CompatState | undefined;
  let loading: Promise<CompatState> | undefined;

  const load = (session: Session): Promise<CompatState> => {
    loading ??= (async () => {
      const root = options.root ?? session.workbench.root;
      const plugins = options.plugins ? [...options.plugins] : await enabledPlugins({ home: options.home, ...(options.project ? { project: options.project } : {}) });
      const found: CompatState = { plugins, warnings: [] };
      const discover = { root, home: options.home, plugins };
      if (want.skills) {
        found.skills = await discoverSkills(discover);
        found.reader = new LetherSkillReader(found.skills.skills, root);
        found.warnings.push(...found.skills.warnings);
      }
      if (want.agents) {
        found.agents = await loadAgentFiles({ ...discover, ...(options.models ? { models: options.models } : {}) });
        found.warnings.push(...found.agents.warnings);
      }
      if (want.tools) {
        found.tools = await loadProjectTools({
          root,
          ...(options.trusted !== undefined ? { trusted: options.trusted } : {}),
          ...(options.toolHashes ? { expect: options.toolHashes } : {}),
        });
        if (found.tools.untrusted) found.warnings.push(`Not loaded, because the project is not trusted: ${found.tools.files.join(", ")}.`);
        found.warnings.push(...found.tools.problems);
      }
      for (const warning of found.warnings) options.onWarning?.(warning);
      state = found;
      return found;
    })();
    return loading;
  };

  return {
    name: options.name ?? "compat",
    kindOf: (tool) => (want.skills && tool === READ_SKILL_TOOL_NAME ? "read" : undefined),
    state: () => state,
    setup: async (session) => { await load(session); },
    agents: async (session) => (await load(session)).agents?.agents ?? {},
    context: async (session) => {
      const { skills } = await load(session);
      return skills ? pathSkillsBlock(skills.skills, session.focusSet(), matchPath) : undefined;
    },
    mount: async (builder, _thread, session) => {
      const found = await load(session);
      const taken = existingTools(builder);
      if (found.reader && found.skills?.skills.length && !taken.has(READ_SKILL_TOOL_NAME)) {
        const reader = found.reader;
        const tool = createReadSkillTool(reader, {
          initialSummaries: await reader.list(),
          descriptionSuffix: SKILL_SUFFIX,
          ...(options.listingBudgetTokens ? { listingBudgetTokens: options.listingBudgetTokens } : {}),
        });
        const folded: GloveFoldArgs<{ name: string; section?: string }> = {
          name: tool.name,
          description: tool.description,
          inputSchema: tool.input_schema!,
          // A refused read (a script, a path out of the skill) is an answer for the model, not a crash.
          do: async (input) => {
            try {
              return await tool.run(input, undefined as never);
            } catch (cause) {
              const message = cause instanceof Error ? cause.message : String(cause);
              return { status: "error", message, data: null };
            }
          },
        };
        builder.fold(folded);
        taken.add(tool.name);
      }
      for (const tool of found.tools?.tools ?? []) {
        if (taken.has(tool.name)) { options.onWarning?.(`The project tool ${tool.name} has the name of a tool Lether already has; it is not added.`); continue; }
        builder.fold(tool);
        taken.add(tool.name);
      }
    },
  };
}

/** Skills only: `glove_read_skill` over project, user and plugin skills. */
export function skillsExtension(options: CompatOptions): CompatExtension {
  return compatExtension({ ...options, name: "compat-skills", agents: false, tools: false });
}

/** Thread kinds from subagent files only. */
export function agentsExtension(options: CompatOptions): CompatExtension {
  return compatExtension({ ...options, name: "compat-agents", skills: false, tools: false });
}

/** Project-local tools only, and only when `trusted` says so. */
export function projectToolsExtension(options: CompatOptions): CompatExtension {
  return compatExtension({ ...options, name: "compat-tools", skills: false, agents: false });
}
