/** `lether sessions`: the saved sessions of this project, and one in detail. */
import { existsSync } from "node:fs";
import { LetherStore, databaseFile, listSessions, openProjectDatabase, type SessionSnapshot } from "lether";
import { UsageError, str, type Values } from "../args.js";
import { realRoot } from "../context.js";
import { homeOf, projectRoot, write, type MainIo } from "../io.js";

function ago(iso: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (seconds < 90) return `${seconds}s ago`;
  if (seconds < 90 * 60) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 36 * 3600) return `${Math.round(seconds / 3600)}h ago`;
  return `${Math.round(seconds / 86400)}d ago`;
}

function oneLine(text: string | null, max = 70): string {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export async function sessionsCommand(io: MainIo, values: Values, positionals: string[]): Promise<number> {
  const root = realRoot(projectRoot(io, str(values.cwd)));
  const home = homeOf(io);
  const [action, id, ...extra] = positionals;
  if (action === undefined || action === "list") {
    if (id !== undefined) throw new UsageError(`Unexpected ${id}.`, "sessions");
    const limitText = str(values.limit);
    const limit = limitText === undefined ? 50 : Number(limitText);
    if (!Number.isInteger(limit) || limit < 1) throw new UsageError(`--limit ${limitText}: give a positive whole number.`, "sessions");
    const sessions = listSessions({ root, home, limit, ...(values.all ? { allRoots: true } : {}) });
    if (values.json) {
      write(io.stdout, JSON.stringify(sessions));
      return 0;
    }
    if (!sessions.length) {
      write(io.stdout, `No saved sessions for ${root}.`);
      return 0;
    }
    for (const session of sessions) {
      const flags = [session.interrupted ? "interrupted" : "", session.inUse ? "in use" : "", session.openTasks ? `${session.openTasks} open task${session.openTasks === 1 ? "" : "s"}` : ""].filter(Boolean);
      write(io.stdout, `${session.id}  ${ago(session.updatedAt).padStart(8)}  ${oneLine(session.title) || "(no request yet)"}${flags.length ? `  [${flags.join(", ")}]` : ""}${values.all && session.root !== root ? `  (${session.root})` : ""}`);
    }
    return 0;
  }
  if (action !== "show") throw new UsageError(`Unknown sessions action ${action}.`, "sessions");
  if (!id) throw new UsageError("lether sessions show needs a session id.", "sessions");
  if (extra.length) throw new UsageError(`Unexpected ${extra.join(" ")}.`, "sessions");
  if (!existsSync(databaseFile({ root, home }))) {
    write(io.stderr, `lether: there are no saved sessions for ${root}.`);
    return 1;
  }
  const db = openProjectDatabase({ root, home });
  try {
    const row = db.session(id);
    if (!row) {
      write(io.stderr, `lether: there is no session ${id} for ${root}. See: lether sessions`);
      return 1;
    }
    const snapshot = row.snapshot ? (JSON.parse(row.snapshot) as SessionSnapshot) : undefined;
    const rootThread = snapshot?.threads.threads.find((thread) => thread.depth === 0)?.id ?? "th_1";
    const messages = new LetherStore(db, { session: id, thread: rootThread }).peek();
    const conversation = messages
      .filter((entry) => entry.text && !entry.tool_results?.length)
      .map((entry) => ({ from: entry.sender, text: entry.text }));
    const detail = {
      id: row.id,
      root: row.root,
      title: row.title,
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
      interrupted: row.turn_open === 1 || row.interrupted_at !== null,
      interruptions: row.interruptions,
      tasks: snapshot?.ledger.tasks.map((task) => ({ id: task.id, title: task.title, status: task.status })) ?? [],
      threads: snapshot?.threads.threads.map((thread) => ({ id: thread.id, name: thread.name, status: thread.status })) ?? [],
      checkpoints: snapshot?.checkpoints ?? [],
      usage: snapshot?.usage ?? {},
      conversation,
    };
    if (values.json) {
      write(io.stdout, JSON.stringify(detail));
      return 0;
    }
    const lines = [
      `session   ${detail.id}`,
      `root      ${detail.root}`,
      `title     ${oneLine(detail.title, 200) || "(no request yet)"}`,
      `created   ${detail.createdAt}`,
      `updated   ${detail.updatedAt}${detail.interrupted ? "  (stopped mid-turn)" : ""}`,
      `tasks     ${detail.tasks.map((task) => `${task.id} ${task.status}: ${task.title}`).join("; ") || "none"}`,
      `threads   ${detail.threads.map((thread) => `${thread.id} ${thread.name} ${thread.status}`).join("; ") || "none"}`,
      `checkpoints ${detail.checkpoints.map((checkpoint) => `${checkpoint.id} (before ${checkpoint.tool}, ${checkpoint.at})`).join("; ") || "none"}`,
      `usage     ${Object.entries(detail.usage).map(([thread, usage]) => `${thread}: ${usage.tokens_in} in, ${usage.tokens_out} out`).join("; ") || "none recorded"}`,
      "",
      "conversation",
      ...conversation.map((entry) => `  ${entry.from === "user" ? "you" : "lether"}: ${oneLine(entry.text, 300)}`),
    ];
    write(io.stdout, lines.join("\n"));
    return 0;
  } finally {
    db.close();
  }
}
