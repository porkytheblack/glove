import type { FoundryApproval } from "glove-foundry";
import type { ToolEnd, ToolStart } from "./session.js";

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: string) => (text: string) => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
export const dim = paint("2");
export const bold = paint("1");
export const red = paint("31");
export const green = paint("32");
export const yellow = paint("33");
export const cyan = paint("36");

const short = (text: string, max = 100) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

function field(input: unknown, name: string): string | undefined {
  const value = input && typeof input === "object" ? (input as Record<string, unknown>)[name] : undefined;
  return typeof value === "string" ? value : undefined;
}

/** One line for a tool call: its name and the argument that says what it touches. */
export function describeTool(name: string, input: unknown): string {
  switch (name) {
    case "read_file":
    case "write_file":
    case "edit_file":
      return `${name} ${field(input, "path") ?? ""}`;
    case "list":
      return `list ${[field(input, "path"), field(input, "pattern")].filter(Boolean).join(" ") || "."}`;
    case "grep":
      return `grep ${JSON.stringify(field(input, "pattern") ?? "")}${field(input, "path") ? ` in ${field(input, "path")}` : ""}`;
    case "bash":
      return `$ ${short(field(input, "command") ?? "", 120)}`;
    case "run_checks":
      return "run_checks";
    case "glove_update_tasks":
      return "tasks";
    case "glove_invoke_subagent":
      return `explorer: ${short(field(input, "prompt") ?? field(input, "task") ?? "", 90)}`;
    default:
      return name;
  }
}

export function printToolStart(tool: ToolStart): void {
  process.stdout.write(`\n${dim("●")} ${cyan(describeTool(tool.name, tool.input))}\n`);
}

export function printToolEnd(tool: ToolEnd): void {
  if (tool.name === "glove_update_tasks") return printTasks(tool.data);
  if (tool.status === "success") {
    if (tool.name === "bash") {
      const text = typeof tool.data === "string" ? tool.data : "";
      const lines = text.split("\n").slice(1, -1).filter(Boolean);
      const shown = lines.slice(-6);
      for (const line of shown) process.stdout.write(`  ${dim(short(line, 160))}\n`);
      if (lines.length > shown.length) process.stdout.write(`  ${dim(`… ${lines.length - shown.length} more lines`)}\n`);
    } else if (tool.name === "edit_file" || tool.name === "write_file") {
      process.stdout.write(`  ${green(short(String(tool.data ?? "done"), 160))}\n`);
    }
    return;
  }
  const mark = tool.status === "aborted" ? yellow("stopped") : red("failed");
  process.stdout.write(`  ${mark} ${dim(short(tool.message ?? "", 200))}\n`);
  if (tool.name === "bash" && typeof tool.data === "string") {
    for (const line of tool.data.split("\n").slice(1, -1).filter(Boolean).slice(-8)) process.stdout.write(`  ${dim(short(line, 160))}\n`);
  }
}

function printTasks(data: unknown): void {
  const tasks = Array.isArray(data) ? data : Array.isArray((data as { tasks?: unknown })?.tasks) ? (data as { tasks: unknown[] }).tasks : [];
  for (const task of tasks as Array<{ content?: string; status?: string }>) {
    const box = task.status === "completed" ? green("✓") : task.status === "in_progress" ? yellow("▸") : dim("○");
    process.stdout.write(`  ${box} ${task.status === "completed" ? dim(task.content ?? "") : task.content ?? ""}\n`);
  }
}

/** What an approval asks, in enough detail to decide: the command, or the edit itself. */
export function describeApproval(approval: FoundryApproval): string {
  const input = approval.toolInput;
  const lines = [`${yellow("Allow")} ${bold(describeTool(approval.toolName, input))}`];
  const description = field(input, "description");
  if (description) lines.push(dim(`  ${description}`));
  if (approval.toolName === "edit_file") {
    for (const line of (field(input, "old_string") ?? "").split("\n").slice(0, 12)) lines.push(red(`  - ${line}`));
    for (const line of (field(input, "new_string") ?? "").split("\n").slice(0, 12)) lines.push(green(`  + ${line}`));
  }
  if (approval.toolName === "write_file") {
    const content = field(input, "content") ?? "";
    lines.push(dim(`  ${content.split("\n").length} lines`));
    for (const line of content.split("\n").slice(0, 8)) lines.push(green(`  + ${line}`));
  }
  return lines.join("\n");
}
