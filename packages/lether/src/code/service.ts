/**
 * One session's view of the code: its index, project card and repo map, in
 * one place other parts of Lether can reach through the session.
 */
import type { Session } from "../session.js";
import { CodeIndex, type Callers } from "./code-index.js";
import { buildProjectCard, packageFor, type PackageInfo, type ProjectCard } from "./project-card.js";
import { repoMap, type MapOptions, type MapResult } from "./repo-map.js";
import type { SemanticProvider } from "./semantic.js";

export interface CodeServiceOptions {
  semantic?: SemanticProvider;
  /** Where the index database lives. Default the session's state directory. */
  stateDir?: string;
}

export class CodeService {
  private made: CodeIndex | undefined;
  private stateDir: string | undefined;
  private provider: SemanticProvider | undefined;
  private card: Promise<ProjectCard> | undefined;
  private seenMutations = -1;

  constructor(readonly session: Session, options: CodeServiceOptions = {}) {
    this.configure(options);
  }

  /** The structural index, opened on first use with the state directory known by then. */
  get index(): CodeIndex {
    this.made ??= new CodeIndex(this.session.workbench, { ...(this.stateDir ? { stateDir: this.stateDir } : {}) });
    return this.made;
  }

  get semantic(): SemanticProvider | undefined {
    return this.provider;
  }

  /**
   * Add options to a service that may already exist, so the result does not depend on who asked
   * for it first. A setting that is already fixed and differs is an error rather than a silent loss.
   */
  configure(options: CodeServiceOptions): void {
    if (options.semantic && options.semantic !== this.provider) {
      if (this.provider) throw new Error("This session's code service already has a different semantic provider.");
      this.provider = options.semantic;
    }
    if (options.stateDir !== undefined && options.stateDir !== this.stateDir) {
      if (this.made) throw new Error("This session's code index is already open in another state directory.");
      this.stateDir = options.stateDir;
    }
  }

  /** A tool may have changed files since the last query: make the index look again. */
  noticeChanges(): void {
    if (this.session.mutations !== this.seenMutations) {
      this.seenMutations = this.session.mutations;
      this.index.invalidate();
    }
  }

  projectCard(fresh = false): Promise<ProjectCard> {
    if (fresh || !this.card) {
      const { workbench } = this.session;
      this.card = workbench.listFiles().then((files) => buildProjectCard(workbench.root, { files, stateDir: workbench.stateDir }));
      this.card.catch(() => { this.card = undefined; });
    }
    return this.card;
  }

  /** Bare import names that point into the project: workspace packages, the Go module. */
  async aliases(): Promise<Map<string, string>> {
    const card = await this.projectCard().catch(() => undefined);
    const aliases = new Map<string, string>();
    for (const pkg of card?.workspace?.packages ?? []) aliases.set(pkg.name, pkg.dir);
    if (card?.name && (card.packageManager === "go" || card.workspace?.kind === "go")) aliases.set(card.name, ".");
    return aliases;
  }

  /**
   * A ranked outline of a directory (relative to the root) within a token
   * budget, boosted towards the session's focus set unless `focus` is given.
   */
  async map(dir: string, options: MapOptions = {}): Promise<MapResult> {
    this.noticeChanges();
    return repoMap(this.index, dir, { focus: this.session.focusSet(), aliases: await this.aliases(), ...options });
  }

  /** The package a path (relative to the root) belongs to, with commands that check only it. */
  async packageFor(path: string): Promise<PackageInfo | undefined> {
    const card = await this.projectCard().catch(() => undefined);
    return packageFor(this.session.workbench.root, path, card);
  }

  /** `RefundService.create` for a line or range of a file (relative to the root), when a symbol holds it. */
  async enclosingSymbol(path: string, line: number, endLine = line): Promise<string | undefined> {
    this.noticeChanges();
    return this.index.enclosingSymbol(path, line, endLine);
  }

  /** Where a symbol is called, name-based, with a one-line summary. */
  async callersOf(symbol: string, options: { exclude?: string; budgetMs?: number; limit?: number } = {}): Promise<Callers> {
    this.noticeChanges();
    return this.index.callersOf(symbol, options);
  }

  async dispose(): Promise<void> {
    await this.made?.close();
  }
}

const services = new WeakMap<Session, CodeService>();

/**
 * The session's code service, made on first use. Options given by a later caller (the code
 * extension's `setup`, say) are added to a service that already exists, so the order in which
 * parts of Lether first ask for it does not matter.
 */
export function codeService(session: Session, options?: CodeServiceOptions): CodeService {
  let service = services.get(session);
  if (!service) {
    service = new CodeService(session, options);
    services.set(session, service);
  } else if (options) {
    service.configure(options);
  }
  return service;
}

/** The service if one was made for this session, without making one. */
export function existingCodeService(session: Session): CodeService | undefined {
  return services.get(session);
}

/** Forget a session's service, after it was disposed. */
export function releaseCodeService(session: Session): void {
  services.delete(session);
}

/**
 * The breadcrumb for a range of a file: `RefundService.create`. For `read`
 * and `grep` to label what they return (`service.ts:120-164 in RefundService.create`).
 * `path` is relative to the project root.
 */
export function enclosingSymbol(session: Session, path: string, line: number, endLine = line): Promise<string | undefined> {
  return codeService(session).enclosingSymbol(path, line, endLine);
}

/** Callers of a symbol, from the session's index. */
export function callersOf(session: Session, symbol: string, options?: { exclude?: string; budgetMs?: number; limit?: number }): Promise<Callers> {
  return codeService(session).callersOf(symbol, options);
}
