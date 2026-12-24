/**
 * `doctor`: what an assembled Lether loaded, from where, and what it did
 * not load and why, as plain text sections. It reads state; it starts
 * nothing, except that listing plugins reads their files.
 */
import { codeService } from "../code/service.js";
import { doctorPlugins, renderPluginDoctor } from "../compat/doctor.js";
import type { CompatExtension } from "../compat/extension.js";
import type { ResolvedProject } from "../config/project.js";
import { describeSettings } from "../config/settings.js";
import { describeTrust, type TrustStatus } from "../config/trust.js";
import type { Lether } from "../lether.js";
import type { McpExtension } from "../mcp/extension.js";
import type { Interruption } from "../store/open.js";
import type { AssembledCommand } from "./assemble.js";
import type { SharedSemantic } from "./semantic.js";

export interface DoctorInput {
  root: string;
  home: string;
  lether: Lether;
  project: ResolvedProject;
  trust: TrustStatus;
  mcp: McpExtension;
  compat: CompatExtension;
  semantic: SharedSemantic | undefined;
  choices: Record<string, boolean>;
  commands: AssembledCommand[];
  problems: ReadonlyArray<string>;
  models: Record<string, string>;
  sessionId?: string;
  interrupted?: Interruption;
}

const indent = (text: string) => text.split("\n").map((line) => `  ${line}`).join("\n");

function section(title: string, lines: ReadonlyArray<string>): string {
  return `${title}\n${lines.length ? lines.map(indent).join("\n") : "  (none)"}`;
}

export async function renderDoctor(input: DoctorInput): Promise<string> {
  const { lether, project, trust, mcp, compat } = input;
  const session = lether.session;
  const sections: string[] = [];

  sections.push(section("Project", [
    `root      ${input.root}`,
    `mode      ${session.policy.mode}`,
    `checks    ${Object.entries(session.profile).map(([name, command]) => `${name}: ${command}`).join("; ") || "none found"}`,
  ]));

  sections.push(section("Trust", [`state     ${trust.state}`, describeTrust(trust)]));

  const settingsFiles = project.settings.files.map((file) => `${file.level.padEnd(8)} ${file.status.padEnd(8)} ${file.path}${file.error ? `: ${file.error}` : ""}`);
  sections.push(section("Settings", [...settingsFiles, describeSettings(project.settings)].filter(Boolean)));

  sections.push(section("Instructions", project.instructions.files.map((file) => `${file.path}${file.importedBy ? ` (imported by ${file.importedBy})` : ""}`)));

  sections.push(section("Models", Object.entries(input.models).map(([role, name]) => `${role.padEnd(9)} ${name}`)));

  let plugins: string;
  try {
    plugins = renderPluginDoctor(await doctorPlugins({ home: input.home, root: input.root, project: input.choices }));
  } catch (cause) {
    plugins = `could not be listed: ${cause instanceof Error ? cause.message : String(cause)}`;
  }
  sections.push(section("Plugins", [plugins]));

  const state = compat.state();
  sections.push(section("Skills and commands", [
    `skills    ${state?.skills?.skills.map((skill) => skill.name).join(", ") || "none"}`,
    `agents    ${Object.keys(state?.agents?.agents ?? {}).join(", ") || "none from files"}`,
    `tools     ${state?.tools?.tools.map((tool) => tool.name).join(", ") || (state?.tools?.untrusted ? "not loaded: the project is not trusted" : "none")}`,
    ...input.commands.map((command) => `/${command.name}${command.argumentHint ? ` ${command.argumentHint}` : ""}  (${command.kind}, ${command.source})`),
  ]));

  sections.push(section("MCP servers", [
    ...mcp.servers().map((view) => `${view.entry.name.padEnd(20)} ${view.state.padEnd(10)} ${view.entry.source} ${view.entry.origin}${view.reason ? `: ${view.reason}` : ""}${view.tools.length ? `\n  tools: ${view.tools.join(", ")}` : ""}`),
    ...mcp.catalogue().shadowed.map((entry) => `${entry.name} from ${entry.origin} is shadowed by a nearer definition`),
  ]));

  const index = codeService(session).index.status();
  sections.push(section("Code index", [`${index.indexed} of ${index.files} source files indexed${index.complete ? "" : " (indexing continues in the background)"}`]));

  sections.push(section("Language servers", input.semantic
    ? (input.semantic.provider.pool?.status() ?? []).map((server) => `${server.language.padEnd(11)} ${server.state.padEnd(14)} ${server.binary ?? server.command}${server.reason ? `: ${server.reason}` : ""}`)
      .concat(trust.state === "trusted" ? [] : ["The project is not trusted: only servers outside it run, and TypeScript is Lether's own, not the project's."])
    : ["off (semantic: false)"]));

  sections.push(section("Session", [
    input.sessionId ? `id        ${input.sessionId}` : "not saved (persist: false)",
    ...(input.interrupted ? [`the previous run stopped mid-turn at ${input.interrupted.at}; ${input.interrupted.tasks.length} tasks and ${input.interrupted.calls} calls were marked`] : []),
    `shell env ${session.workbench.shellEnv.names().join(", ") || "unchanged"}`,
    `base env  ${Object.keys(session.workbench.baseEnv).sort().join(", ") || "none from settings"}`,
  ]));

  sections.push(section("Problems", [...new Set(input.problems)]));
  return sections.join("\n\n");
}
