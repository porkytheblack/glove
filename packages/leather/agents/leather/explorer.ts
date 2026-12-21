import { defineSubagent } from "glove-foundry";
import type { Workspace } from "../../src/workspace.js";
import { readOnlyTools } from "./tools.js";

/**
 * A read-only subagent for questions that take many reads to answer ("where
 * is auth handled?", "what calls this?"). Its reads stay in its own context;
 * only the answer comes back.
 */
export function explorer(ws: Workspace) {
  return defineSubagent({
    name: "explorer",
    description:
      "Answers a question about the codebase by searching and reading files, and reports back with paths and line numbers. It cannot change anything. Give it a specific question.",
    systemPrompt: [
      `You explore a codebase at ${ws.root} to answer one question.`,
      "Search with grep and list, read with read_file. Be thorough but stop as soon as you can answer.",
      "Answer with the facts found, each with path:line, and say what you could not find. No advice unless asked.",
    ].join("\n"),
    tools: readOnlyTools(ws),
    compactionInstructions: "Keep the question, the files read and every finding with its path:line.",
  });
}
