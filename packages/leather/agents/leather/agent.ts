import { join } from "node:path";
import { useReadSkill } from "glove-core";
import { loadContentSkillsFromFs } from "glove-core/content-skills-fs";
import { defineAgent } from "glove-foundry";
import { FileStore } from "../../src/file-store.js";
import { leatherModel } from "../../src/models.js";
import { explorer } from "./explorer.js";
import { gitStatus } from "./git-status.js";
import { SKILL_DIRS, leatherPrompt } from "./prompt.js";
import { runContext } from "./run-context.js";
import { WRITE_TOOLS, leatherTools } from "./tools.js";

/**
 * Leather. One instance per project (its context holds the root), one
 * conversation per session, a fresh run per message assembled from the
 * project's current files and leather.json.
 */
export default defineAgent({
  description: "A coding agent that works in one project's working tree",
  store: ({ conversationId }) => FileStore.open(conversationId),
  model: async (_agent, ctx) => leatherModel((await runContext(ctx)).config, ctx.request.context?.demo),
  systemPrompt: async (_agent, ctx) => {
    const { ws, config, mode } = await runContext(ctx);
    return leatherPrompt(ws, config, mode);
  },
  tools: async (_agent, ctx) => {
    const { ws, config } = await runContext(ctx);
    return leatherTools(ws, config);
  },
  // None of Foundry's built-in tools (schedules, spawn, transmissions, shared
  // workspace): a session is the person at the terminal and one project.
  builtins: [],
  // Plan mode keeps every tool that only reads, and nothing that writes or
  // runs. Glove's inbox tool is for agents that wait on outside work; Leather doesn't.
  filterTools: async (tools, _selection, run) => {
    const { mode } = await runContext(run);
    return tools.filter((tool) => tool.name !== "glove_post_to_inbox" && !(mode === "plan" && WRITE_TOOLS.has(tool.name)));
  },
  subagents: async (_agent, ctx) => [explorer((await runContext(ctx)).ws)],
  contextProviders: async (_agent, ctx) => {
    const { ws } = await runContext(ctx);
    return [{ provider: (signal?: AbortSignal) => gitStatus(ws, signal), delivery: "request" as const, key: "git-status" }];
  },
  compactionLimit: 150_000,
  compactionInstructions: [
    "Summarise the session so the work can continue from the summary alone.",
    "Keep: the user's requests and constraints, every file changed and how, the task list and its state, the checks run and their last results, failing tests and errors still open, decisions made and why.",
    "Drop: file contents that can be read again, and resolved dead ends.",
  ].join("\n"),
  // Skills the project ships for agents (.leather/skills, .claude/skills), read on demand.
  async configure(agent, ctx) {
    const { ws } = await runContext(ctx);
    const skills = (await Promise.all(SKILL_DIRS.map((dir) => loadContentSkillsFromFs(join(ws.root, dir))))).flat();
    if (skills.length > 0) useReadSkill(agent, skills);
  },
});
