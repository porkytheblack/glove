import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  permissionKey,
  type Message,
  type PermissionStatus,
  type StoreAdapter,
  type TokenConsumptionCounter,
} from "glove-core";
import { dataPath } from "./paths.js";

interface Saved {
  messages: Message[];
  permissions: Record<string, PermissionStatus>;
  tokens: number;
  turns: number;
}

/**
 * A conversation on disk. Foundry runs every message in a fresh process, so
 * history and standing permissions ("always allow sharing the deck with
 * Sam") have to outlive it. One host; use a database store for more.
 */
export class FileStore implements StoreAdapter {
  readonly identifier: string;
  private readonly file: string;

  constructor(conversationId: string) {
    this.identifier = conversationId;
    this.file = dataPath("transcripts", `${Buffer.from(conversationId).toString("hex")}.json`);
  }

  private read(): Saved {
    try {
      return JSON.parse(readFileSync(this.file, "utf8")) as Saved;
    } catch {
      return { messages: [], permissions: {}, tokens: 0, turns: 0 };
    }
  }

  private change(edit: (saved: Saved) => void): void {
    const saved = this.read();
    edit(saved);
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(saved));
    renameSync(`${this.file}.tmp`, this.file);
  }

  async getMessages() { return this.read().messages; }
  async appendMessages(messages: Message[]) { this.change((saved) => { saved.messages.push(...messages); }); }
  async getTokenCount() { return this.read().tokens; }
  async addTokens(usage: TokenConsumptionCounter) { this.change((saved) => { saved.tokens += usage.tokens_in + usage.tokens_out; }); }
  async getTurnCount() { return this.read().turns; }
  async incrementTurn() { this.change((saved) => { saved.turns++; }); }
  async resetCounters() { this.change((saved) => { saved.tokens = 0; saved.turns = 0; }); }
  async getPermission(toolName: string, input?: unknown) {
    return this.read().permissions[permissionKey(toolName, input)] ?? "unset";
  }
  async setPermission(toolName: string, status: PermissionStatus, input?: unknown) {
    this.change((saved) => {
      const key = permissionKey(toolName, input);
      if (status === "unset") delete saved.permissions[key];
      else saved.permissions[key] = status;
    });
  }
}
