// Transcripts in files, one for each conversation. Every change is a line at
// the end of its file, so a long conversation costs no more to go on with
// than a short one, and a crash cuts off the line that was being written and
// nothing before it.

import { mkdir, open, readFile, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { MemoryStore, type InboxItem, type Message, type StoreAdapter, type Task, type TokenConsumptionCounter } from "glove-core";
import type { FoundryApplicationOptions } from "./application.js";
import { fileNameOf } from "./paths.js";

/**
 * Conversations in files, as the `conversationStore` of an application. For
 * one computer: a conversation has one run at a time, and that is what writes
 * to its file. What a person allowed holds for the run they were asked in, and
 * the next one asks again.
 */
export function fileConversations({ directory }: { readonly directory: string }): NonNullable<FoundryApplicationOptions["conversationStore"]> {
  if (!directory.trim()) throw new Error("fileConversations needs a directory.");
  return ({ conversationId }) => FileConversation.open(resolve(directory, fileNameOf(conversationId)), conversationId);
}

/** Delete conversations that `fileConversations` keeps in this directory. Those that aren't there are fine. */
export async function deleteFileConversations({ directory, conversationIds }: { readonly directory: string; readonly conversationIds: ReadonlyArray<string> }): Promise<void> {
  for (const id of conversationIds) {
    const path = resolve(directory, fileNameOf(id));
    // Its subagents have a folder beside its file.
    for (const one of [fileOf(path), path]) await rm(one, { recursive: true, force: true });
  }
}

const fileOf = (path: string) => `${path}.jsonl`;

type TaskUpdates = Parameters<MemoryStore["updateTask"]>[1];
type InboxUpdates = Parameters<MemoryStore["updateInboxItem"]>[1];

/** What can happen to a conversation: a line of its file. */
type Change =
  | { readonly kind: "messages"; readonly messages: Message[] }
  | { readonly kind: "tokens"; readonly tokens: TokenConsumptionCounter }
  | { readonly kind: "context"; readonly tokens: number }
  | { readonly kind: "turn" }
  | { readonly kind: "reset" }
  | { readonly kind: "tasks"; readonly tasks: Task[] }
  | { readonly kind: "task"; readonly id: string; readonly updates: TaskUpdates }
  | { readonly kind: "inbox"; readonly item: InboxItem }
  | { readonly kind: "answer"; readonly id: string; readonly updates: InboxUpdates };

class FileConversation extends MemoryStore {
  private readonly subagents = new Map<string, Promise<StoreAdapter>>();
  private turn: Promise<unknown> = Promise.resolve();
  /** Whether the file ends where a line does. */
  private whole = true;

  private constructor(id: string, private readonly path: string) {
    super(id);
  }

  static async open(path: string, id: string): Promise<StoreAdapter> {
    const conversation = new FileConversation(id, path);
    const text = await readFile(conversation.file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "";
      throw error;
    });
    conversation.whole = text === "" || text.endsWith("\n");
    for (const line of text.split("\n")) {
      const change = changeIn(line);
      if (change) await conversation.apply(change);
    }
    return conversation;
  }

  override appendMessages(messages: Message[]) { return this.change({ kind: "messages", messages }); }
  override addTokens(tokens: TokenConsumptionCounter) { return this.change({ kind: "tokens", tokens }); }
  override setContextTokens(tokens: number) { return this.change({ kind: "context", tokens }); }
  override incrementTurn() { return this.change({ kind: "turn" }); }
  override resetCounters() { return this.change({ kind: "reset" }); }
  override addTasks(tasks: Task[]) { return this.change({ kind: "tasks", tasks }); }
  override updateTask(id: string, updates: TaskUpdates) { return this.change({ kind: "task", id, updates }); }
  override addInboxItem(item: InboxItem) { return this.change({ kind: "inbox", item }); }
  override updateInboxItem(id: string, updates: InboxUpdates) { return this.change({ kind: "answer", id, updates }); }

  /** A subagent that comes back has a file beside this one. Any other forgets with the run. */
  override createSubAgentStore(namespace: string, durable = false): Promise<StoreAdapter> {
    if (!durable) return super.createSubAgentStore(namespace);
    const store = this.subagents.get(namespace) ?? FileConversation.open(join(this.path, fileNameOf(namespace)), `${this.identifier}__${namespace}`);
    this.subagents.set(namespace, store);
    return store;
  }

  private get file(): string {
    return fileOf(this.path);
  }

  /** One change after the other. It counts once it is written. */
  private change(change: Change): Promise<void> {
    const done = this.turn.then(async () => {
      await this.write(`${JSON.stringify(change)}\n`);
      await this.apply(change);
    });
    this.turn = done.catch(() => undefined);
    return done;
  }

  private apply(change: Change): Promise<void> {
    switch (change.kind) {
      case "messages": return super.appendMessages(change.messages);
      case "tokens": return super.addTokens(change.tokens);
      case "context": return super.setContextTokens(change.tokens);
      case "turn": return super.incrementTurn();
      case "reset": return super.resetCounters();
      case "tasks": return super.addTasks(change.tasks);
      case "task": return super.updateTask(change.id, change.updates);
      case "inbox": return super.addInboxItem(change.item);
      case "answer": return super.updateInboxItem(change.id, change.updates);
      default: throw new Error(`"${this.file}" was written by a newer version of Glove Foundry.`);
    }
  }

  private async write(line: string): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    const file = await open(this.file, "a", 0o600);
    try {
      // A line that was cut off ends here, and is nobody's.
      const text = this.whole ? line : `\n${line}`;
      this.whole = false;
      await file.appendFile(text);
      await file.sync();
      this.whole = true;
    } finally {
      await file.close();
    }
  }
}

/** Nothing for a line that was cut off. The part of an object that got written is never an object itself. */
function changeIn(line: string): Change | undefined {
  try {
    return JSON.parse(line) as Change;
  } catch {
    return undefined;
  }
}
