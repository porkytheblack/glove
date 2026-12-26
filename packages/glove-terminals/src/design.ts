// From what an agent wrote to a terminal that can be stored: read, filled
// from its template, merged into what is there, checked, and given its records.

import { applyChange, merge } from "./change";
import { cachesIn, checkDocument, type CacheNames, type DocumentHost } from "./check";
import type { DataFields, TerminalDocument, TerminalDraft, TerminalProblem } from "./document";
import type { TerminalsConfig } from "./host";
import { writeProblems } from "./needs";
import { readDraft, type TerminalSource } from "./read";
import { runRows, type Rows } from "./rows";
import { fillTemplate, type TerminalTemplate } from "./template";
import type { StoredTerminal } from "./terminal";

/** The most text that is read at all. A description in XML is a few times as long as what it says. */
const SOURCE_BYTES = 1024 * 1024;

/** The parts of a terminal that its description decides. */
export interface Design {
  readonly ok: true;
  readonly document: TerminalDocument;
  readonly state?: DataFields;
  readonly stack?: ReadonlyArray<string>;
  readonly rows?: Rows;
  readonly data?: DataFields;
  readonly template?: string;
  /** A change said how long it stays open from now on. */
  readonly renewed?: boolean;
  readonly leftOut: ReadonlyArray<TerminalProblem>;
}

export interface NoDesign {
  readonly ok: false;
  readonly problems: ReadonlyArray<TerminalProblem>;
  readonly leftOut: ReadonlyArray<TerminalProblem>;
}

export class Designer {
  constructor(private readonly config: TerminalsConfig, private readonly now: () => Date) {}

  /** Work out a new terminal. */
  async create(source: TerminalSource): Promise<Design | NoDesign> {
    const read = this.read(source);
    if ("ok" in read) return read;
    const { template: name, ...change } = read.draft;
    const { data: given } = read;
    if (name === undefined || name === null) {
      const leftOut = given ? [...read.leftOut, { at: "data", problem: "Data fills a template, and this names none." }] : read.leftOut;
      return this.check(merge({}, change), { leftOut });
    }
    const templates = await this.templates();
    const template = templates.find((one) => one.template === name);
    if (!template) {
      const names = templates.map((one) => `"${one.template}"`).join(", ");
      return refused([{ at: "template", problem: `There is no template "${String(name)}".${names ? ` There is ${names}.` : ""}` }], read.leftOut);
    }
    const filled = fillTemplate(template, given);
    if ("problems" in filled) return refused(filled.problems, read.leftOut);
    const leftOut = [...read.leftOut, ...filled.leftOut];
    const changed = applyChange(filled.draft, change);
    if ("problems" in changed) return refused(changed.problems, leftOut);
    return this.check(changed.draft, { data: filled.data, template: template.template, leftOut });
  }

  /** Work out what an open terminal becomes. What people did on it stays. */
  async change(terminal: StoredTerminal, source: TerminalSource): Promise<Design | NoDesign> {
    const read = this.read(source);
    if ("ok" in read) return read;
    const { template: name, ...change } = read.draft;
    const leftOut = [...read.leftOut];
    if (name !== undefined || read.data) leftOut.push({ at: name === undefined ? "data" : "template", problem: "A template is filled when a terminal opens. Change what you see of it instead." });
    const answered = new Set(terminal.answers.map((answer) => answer.tab));
    const locked = (Array.isArray(change.tabs) ? change.tabs as DataFields[] : []).flatMap((tab, index) => answered.has(String(tab.id))
      ? [{ at: `tabs[${index}]`, problem: `The tab "${String(tab.id)}" has its answer, so it can't be changed.` }] : []);
    if (locked.length) return refused(locked, leftOut);
    const changed = applyChange({ ...terminal.document, ...(terminal.state ? { state: terminal.state } : {}) }, change);
    if ("problems" in changed) return refused(changed.problems, leftOut);
    const design = await this.check(changed.draft, { data: terminal.data, template: terminal.template, leftOut });
    if (!design.ok) return design;
    const { layers } = design.document;
    return {
      ...design,
      renewed: change.expires !== undefined,
      // The layers people opened stay open, as far as they are still there.
      ...(layers && !Array.isArray(change.stack) ? { stack: (terminal.stack ?? []).filter((id) => layers.some((layer) => layer.id === id)) } : {}),
    };
  }

  /** What would never work about a template, whatever it is filled with. */
  async problemsOf({ document }: TerminalTemplate): Promise<ReadonlyArray<TerminalProblem>> {
    if (typeof document === "function") return [];
    const { draft, problems } = readDraft({ document });
    if (problems.length) return problems;
    const checked = await this.check(merge({}, draft), { data: {}, leftOut: [] });
    return checked.ok ? [] : checked.problems.map((one) => ({ ...one, at: one.at ? `document.${one.at}` : "document" }));
  }

  /** The application's templates, and then the ones the agent saved. The application's own name wins. */
  async templates(): Promise<ReadonlyArray<TerminalTemplate>> {
    const own = this.config.templates ?? [];
    const saved = await this.config.savedTemplates?.list(this.config.agent) ?? [];
    return [...own, ...saved.filter((one) => !own.some((other) => other.template === one.template))];
  }

  private read(source: TerminalSource): { draft: TerminalDraft; data?: ReturnType<typeof readDraft>["data"]; leftOut: ReadonlyArray<TerminalProblem> } | NoDesign {
    const most = Math.max(SOURCE_BYTES, 4 * (this.config.maxBytes ?? 0));
    const bytes = new TextEncoder().encode("text" in source ? source.text : JSON.stringify(source.document) ?? "").length;
    if (bytes > most) return refused([{ at: "", problem: `It is ${Math.ceil(bytes / 1024)} KiB, and this host reads up to ${Math.floor(most / 1024)}.` }]);
    const { draft, data, problems, leftOut } = readDraft(source);
    return problems.length ? refused(problems, leftOut) : { draft, ...(data ? { data } : {}), leftOut };
  }

  private async check(draft: TerminalDraft, from: { data?: DataFields; template?: string; leftOut: ReadonlyArray<TerminalProblem> }): Promise<Design | NoDesign> {
    const { caches } = this.config;
    const designs = new Map<string, CacheNames>();
    if (caches) await Promise.all([...cachesIn(draft)].map(async (name) => {
      const design = await caches.definition(name);
      if (design) designs.set(name, design);
    }));
    const checked = checkDocument(draft, this.host(caches && designs, from.data !== undefined));
    const leftOut = [...from.leftOut, ...checked.leftOut];
    if (!checked.ok) return refused(checked.problems, leftOut);
    const { state, ...document } = checked.document;
    const problems = caches ? await writeProblems(document, caches) : [];
    const live = { document, ...(state ? { state } : {}), ...(from.data ? { data: from.data } : {}) };
    const ran = document.rows && caches ? await runRows(live, caches) : undefined;
    if (ran) { problems.push(...ran.problems); leftOut.push(...ran.leftOut); }
    if (problems.length) return refused(problems, leftOut);
    return {
      ok: true, ...live, leftOut,
      ...(document.layers ? { stack: document.stack ?? [] } : {}),
      ...(ran ? { rows: ran.rows } : {}),
      ...(from.template ? { template: from.template } : {}),
    };
  }

  private host(caches: ReadonlyMap<string, CacheNames> | undefined, hasData: boolean): DocumentHost {
    const { actions, icons, keepSecret, files, backgrounds, maxBytes, pictures } = this.config;
    return {
      now: this.now(),
      hasTool: (name) => actions?.has(name) ?? false,
      hasAccount: (tool, account) => actions?.hasAccount?.(tool, account) ?? false,
      keepsSecrets: keepSecret !== undefined,
      keepsFiles: files !== undefined,
      allowsPicture: pictureRule(pictures),
      hasData,
      ...(caches ? { caches } : {}),
      ...(icons ? { hasIcon: (name: string) => icons.has(name) } : {}),
      ...(backgrounds ? { backgrounds } : {}),
      ...(maxBytes ? { maxBytes } : {}),
    };
  }
}

/** Whether a picture may be shown from an address. An address can carry words to whoever runs the site, so by default none is. */
export function pictureRule(pictures: TerminalsConfig["pictures"]): (url: URL) => boolean {
  if (typeof pictures === "function") return pictures;
  const sites = (pictures ?? []).map((site) => site.toLowerCase());
  return ({ hostname }) => sites.some((site) => hostname === site || hostname.endsWith(`.${site}`));
}

function refused(problems: ReadonlyArray<TerminalProblem>, leftOut: ReadonlyArray<TerminalProblem> = []): NoDesign {
  return { ok: false, problems, leftOut };
}
