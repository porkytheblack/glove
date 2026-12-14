/**
 * The Foundry conversation's own record of a Lether session: the requests
 * and final replies (what Foundry's transcript API and inspector show) and
 * the saved Lether session id that continues it.
 *
 * Lether keeps the full transcript (tool calls, results, the ledger) in its
 * own store; this is a projection, so Foundry clients see the conversation
 * without Foundry owning the agent's history. One JSON file per conversation
 * under `<home>/.lether/state/foundry/conversations`, written whole through a
 * temporary file, because a run's process and the runtime both read it.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { permissionKey, type Message, type PermissionStatus, type StoreAdapter, type TokenConsumptionCounter } from "glove-core";

const MAX_MESSAGES = 1000;

interface Saved {
  messages: Message[];
  permissions: Record<string, PermissionStatus>;
  tokens: number;
  turns: number;
  /** The saved Lether session this conversation continues. */
  letherSessionId?: string;
}

export function conversationsDir(home: string): string {
  return join(home, ".lether", "state", "foundry", "conversations");
}

export class ConversationFileStore implements StoreAdapter {
  readonly identifier: string;
  private readonly file: string;

  constructor(home: string, conversationId: string) {
    const directory = conversationsDir(home);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.identifier = conversationId;
    // Hex keeps any id a safe file name.
    this.file = join(directory, `${Buffer.from(conversationId, "utf8").toString("hex")}.json`);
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
    if (saved.messages.length > MAX_MESSAGES) saved.messages = saved.messages.slice(-MAX_MESSAGES);
    const temporary = `${this.file}.${randomBytes(6).toString("hex")}.tmp`;
    writeFileSync(temporary, JSON.stringify(saved), { mode: 0o600 });
    renameSync(temporary, this.file);
  }

  letherSessionId(): string | undefined {
    return this.read().letherSessionId;
  }

  setLetherSessionId(id: string): void {
    this.change((saved) => { saved.letherSessionId = id; });
  }

  async getMessages(): Promise<Message[]> { return this.read().messages; }
  async appendMessages(messages: Message[]): Promise<void> { this.change((saved) => { saved.messages.push(...messages); }); }
  async getTokenCount(): Promise<number> { return this.read().tokens; }
  async addTokens(args: TokenConsumptionCounter): Promise<void> { this.change((saved) => { saved.tokens += args.tokens_in + args.tokens_out; }); }
  async getTurnCount(): Promise<number> { return this.read().turns; }
  async incrementTurn(): Promise<void> { this.change((saved) => { saved.turns++; }); }
  async resetCounters(): Promise<void> { this.change((saved) => { saved.tokens = 0; saved.turns = 0; }); }
  async getPermission(toolName: string, input?: unknown): Promise<PermissionStatus> { return this.read().permissions[permissionKey(toolName, input)] ?? "unset"; }
  async setPermission(toolName: string, status: PermissionStatus, input?: unknown): Promise<void> {
    this.change((saved) => {
      const key = permissionKey(toolName, input);
      if (status === "unset") delete saved.permissions[key];
      else saved.permissions[key] = status;
    });
  }
}
