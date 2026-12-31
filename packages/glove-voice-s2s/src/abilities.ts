// ─────────────────────────────────────────────────────────────────────────────
// What a voice model is told an agent can do, when it hands requests over and
// calls no tools itself. A tool's name and schema are of no use to it. It needs
// to know what to say yes to, and what to pass on.
// ─────────────────────────────────────────────────────────────────────────────

import type { S2STool } from "./types";

/** Tools whose description lists what they reach, one `- name: what for` a line. */
const HELPERS = new Set(["glove_invoke_subagent", "glove_foundry_delegate"]);
const SKILLS = "glove_invoke_skill";

/** Tools that keep what the caller says. The agent's model only hears it when something is handed over. */
const RECORDS =
  /^(record_fact|glove_(goal_update|form_fill|context_(set|update)|memory_(add|update)_node|episodic_(record|update)))$/;

/** Glove's own tools that come as a set, in the words of somebody on a call. */
const SETS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^glove_form_start$/, "Fill in forms with the caller."],
  [/^glove_(context_get|memory_(find|get|query)|episodic_(find|search|timeline))$/, "Look up what it remembers from before."],
  [/^glove_resources_(glob|grep|ls|read|search)$/, "Look things up in its documents."],
  [/^glove_resources_(edit|write)$/, "Write and change its documents."],
  [/^glove_mesh_send_message$/, "Message the other agents it works with."],
];

/** Glove's own tools that are no use to know about, or that one of the lines above speaks for. */
const INTERNAL =
  /^glove_(update_tasks|post_to_inbox|read_skill|foundry_reply|(goal|form|context|memory|episodic|resources|mesh)_\w+)$/;

/** Paragraphs on what can be handed over to an agent with these tools. */
export function describeAbilities(tools: ReadonlyArray<S2STool>): string[] {
  const does = new Set<string>();
  const helpers = new Set<string>();
  const skills = new Set<string>();
  let records = false;
  for (const tool of tools) {
    if (RECORDS.test(tool.name)) records = true;
    if (HELPERS.has(tool.name)) for (const entry of listed(tool)) helpers.add(entry);
    else if (tool.name === SKILLS) for (const entry of listed(tool)) skills.add(entry);
    else {
      const set = SETS.find(([names]) => names.test(tool.name));
      if (set) does.add(set[1]);
      else if (!INTERNAL.test(tool.name)) does.add(shorten(tool.description.trim().split("\n", 1)[0]!.trim() || tool.name));
    }
  }
  return [
    ...section("The backend can:", does),
    ...section("It has helpers for longer or specialist work:", helpers),
    ...section("It has instructions of its own on:", skills),
    ...(records
      ? ["The backend also records what the caller tells you, and can only do that when you delegate. " +
          "Delegate each answer the caller gives to a question of yours, and each fact or preference that matters later, even when nothing else has to be done."]
      : []),
  ];
}

function section(title: string, lines: ReadonlySet<string>): string[] {
  return lines.size ? [[title, ...[...lines].map((line) => `- ${line}`)].join("\n")] : [];
}

/** The entries in a description such as "Available subagents:\n- checker — Checks the figures". */
function listed(tool: S2STool): string[] {
  return tool.description
    .split("\n")
    .filter((line) => line.startsWith("- "))
    .map((line) => shorten(line.slice(2).trim().replace(/^(\S+) — /, "$1: ")));
}

function shorten(line: string): string {
  return line.length <= 240 ? line : `${line.slice(0, 240).replace(/\s+\S*$/, "")}…`;
}
