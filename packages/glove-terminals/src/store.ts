// Where terminals are kept.

import { hasWork, type StoredTerminal, type TerminalStatus } from "./terminal";
import type { TemplateStore, TerminalTemplate } from "./template";

/** Where terminals are kept. A store holds each one whole and needs to know nothing about them. */
export interface TerminalStore {
  readonly identifier: string;
  /** Add a terminal. False when its id is taken. */
  create(terminal: StoredTerminal): Promise<boolean>;
  get(id: string): Promise<StoredTerminal | null>;
  list(filter?: TerminalFilter): Promise<StoredTerminal[]>;
  /** Swap in a new version, only if the stored one is still at `revision`. Must be atomic: this is what makes an answer count once. */
  replace(terminal: StoredTerminal, revision: number): Promise<boolean>;
  /**
   * Hear of versions that other processes stored, for a store that can tell.
   * Whoever has the terminal open then sees them at once. Without it, they are
   * looked for every two seconds. Returns a function that stops it.
   */
  watch?(listener: (terminal: StoredTerminal) => void): () => void;
}

export interface TerminalFilter {
  readonly agent?: string;
  readonly status?: TerminalStatus;
  /** Only the ones something is still to be done for, as `hasWork` says. */
  readonly work?: true;
}

export function matches(terminal: StoredTerminal, { agent, status, work }: TerminalFilter = {}): boolean {
  return (agent === undefined || terminal.agent === agent) && (status === undefined || terminal.status === status) && (!work || hasWork(terminal));
}

/** Terminals in memory, for tests. They are gone when the process stops, and so are the answers people gave. */
export class MemoryTerminalStore implements TerminalStore {
  readonly identifier = "memory";
  private readonly terminals = new Map<string, StoredTerminal>();

  async create(terminal: StoredTerminal): Promise<boolean> {
    if (this.terminals.has(terminal.id)) return false;
    this.terminals.set(terminal.id, structuredClone(terminal));
    return true;
  }

  async get(id: string): Promise<StoredTerminal | null> {
    return structuredClone(this.terminals.get(id) ?? null);
  }

  async list(filter?: TerminalFilter): Promise<StoredTerminal[]> {
    return structuredClone([...this.terminals.values()].filter((terminal) => matches(terminal, filter)));
  }

  async replace(terminal: StoredTerminal, revision: number): Promise<boolean> {
    if (this.terminals.get(terminal.id)?.revision !== revision) return false;
    this.terminals.set(terminal.id, structuredClone(terminal));
    return true;
  }

  /** Delete a terminal. False when there is none. */
  async remove(id: string): Promise<boolean> {
    return this.terminals.delete(id);
  }
}

/** Saved templates in memory, for tests. */
export class MemoryTemplateStore implements TemplateStore {
  private readonly templates = new Map<string, Map<string, TerminalTemplate>>();

  async list(agent: string): Promise<ReadonlyArray<TerminalTemplate>> {
    return [...this.templates.get(agent)?.values() ?? []];
  }

  async put(agent: string, template: TerminalTemplate): Promise<void> {
    const own = this.templates.get(agent) ?? new Map<string, TerminalTemplate>();
    this.templates.set(agent, own.set(template.template, structuredClone(template)));
  }

  async remove(agent: string, name: string): Promise<boolean> {
    return this.templates.get(agent)?.delete(name) ?? false;
  }
}
