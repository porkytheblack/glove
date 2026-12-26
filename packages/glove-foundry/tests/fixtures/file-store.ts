import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { permissionKey, type Message, type PermissionStatus, type StoreAdapter, type TokenConsumptionCounter } from "glove-core";

interface Saved { messages: Message[]; permissions: Record<string, PermissionStatus>; tokens: number; turns: number; issued?: number }

/** Transcripts and permission decisions on disk, so a restarted runtime finds them. */
export class FileStore implements StoreAdapter {
  readonly identifier: string;
  private readonly file: string;
  constructor(directory: string, conversationId: string) {
    mkdirSync(directory, { recursive: true });
    this.identifier = conversationId;
    this.file = join(directory, `${Buffer.from(conversationId).toString("hex")}.json`);
  }
  private read(): Saved {
    try { return JSON.parse(readFileSync(this.file, "utf8")) as Saved; } catch { return { messages: [], permissions: {}, tokens: 0, turns: 0 }; }
  }
  private change(edit: (saved: Saved) => void): void {
    const saved = this.read();
    edit(saved);
    writeFileSync(this.file, JSON.stringify(saved));
  }
  async getMessages() { return this.read().messages; }
  async appendMessages(messages: Message[]) { this.change((saved) => { saved.messages.push(...messages); }); }
  async getTokenCount() { return this.read().tokens; }
  async addTokens(args: TokenConsumptionCounter) { this.change((saved) => { saved.tokens += args.tokens_in + args.tokens_out; }); }
  async getTurnCount() { return this.read().turns; }
  async incrementTurn() { this.change((saved) => { saved.turns++; }); }
  async resetCounters() { this.change((saved) => { saved.tokens = 0; saved.turns = 0; }); }
  /** The store issues tool call ids, numbered on disk, so a restart carries on counting. */
  async newToolCallUid(call: { readonly tool_name: string }) {
    let uid = "";
    this.change((saved) => {
      saved.issued = (saved.issued ?? 0) + 1;
      uid = `${this.identifier}/${call.tool_name}/${saved.issued}`;
    });
    return uid;
  }
  async getPermission(toolName: string, input?: unknown) { return this.read().permissions[permissionKey(toolName, input)] ?? "unset"; }
  async setPermission(toolName: string, status: PermissionStatus, input?: unknown) {
    this.change((saved) => {
      const key = permissionKey(toolName, input);
      if (status === "unset") delete saved.permissions[key];
      else saved.permissions[key] = status;
    });
  }
}
