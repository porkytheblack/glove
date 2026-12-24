/**
 * The interface's state outside React: the event stream folded with
 * `reduce`, the printed (static) part of the transcript, the prompt queue,
 * the running turn and its AbortController, and the built-in commands.
 *
 * Components read a published snapshot through `useSyncExternalStore`.
 * Publishing is coalesced (one per frame at most), so a burst of
 * `text.delta` events costs one render, not one per chunk.
 */
import { initialView, reduce, type EventView, type LetherEvent, type Mode, type Surface } from "lether";

const MODES: readonly Mode[] = ["plan", "default", "accept-edits", "auto"];
import { BUILTINS, isBuiltin, parseSlash, projectHints } from "./commands.js";
import { headLines, oneLine } from "./format.js";
import {
  advance, costReport, isVisible, threadLabel, toolParts, turnSummary,
  type DisplayItem, type TurnSummary,
} from "./model.js";

export interface QueuedPrompt {
  /** What the user typed, shown in the queue. */
  label: string;
}

export interface RewindConfirm {
  checkpoint: string;
  changes: string[];
  diff: string;
}

export interface TuiState {
  view: EventView;
  /** Printed lines, in order. Only ever appended to, except by /clear (which bumps `epoch`). */
  committed: DisplayItem[];
  epoch: number;
  /** The newest seq of the root thread's transcript already printed; later entries are drawn live. */
  printed: number;
  queue: QueuedPrompt[];
  running: boolean;
  turnStartedAt?: number;
  lastSummary?: TurnSummary;
  panels: { tasks: boolean; threads: boolean };
  focus?: string;
  /** A one-line hint under the prompt, such as "Press Ctrl+C again to quit". */
  notice?: string;
  confirm?: RewindConfirm;
  /** A built-in command that is still working, such as /doctor. */
  busy?: string;
}

export interface ControllerOptions {
  /** Called by /quit and /exit. */
  onQuit?: (code: number) => void;
  /** Called by /clear to wipe the terminal before the transcript is printed again from empty. */
  clearScreen?: () => void;
}

const KEYS_HELP = [
  "Enter            send the prompt (queued while a turn runs)",
  "Alt+Enter, Ctrl+J  new line (or end the line with \\ and press Enter)",
  "Up / Down        move between lines, then through earlier prompts",
  "Tab              complete a /command",
  "Esc              interrupt the running turn (when idle: clear the prompt)",
  "Ctrl+C           interrupt; press again (or when idle) to quit",
  "Ctrl+T / Ctrl+O  show or hide the tasks / threads panel",
  "Ctrl+L           clear the screen",
  "Ctrl+U / Ctrl+W  delete to the start of the line / the word before the cursor",
  "Approvals        y allow once · a always allow · n deny · d deny with a note · arrows + Enter",
  "Questions        type the answer + Enter · a number picks an option · Esc skips",
];

type Queued = QueuedPrompt & { text: string };

export class TuiController {
  private state: TuiState;
  private published: TuiState;
  private readonly listeners = new Set<() => void>();
  private timer: NodeJS.Timeout | undefined;
  private unsubscribe: (() => void) | undefined;
  private readonly queue: Queued[] = [];
  private active: AbortController | undefined;
  private running: Promise<void> | undefined;
  private stopped = false;
  /** The newest seq of the root thread's transcript that is printed. */
  private cursor = 0;
  private turnStartSeq = 0;
  private noteCounter = 0;

  constructor(private readonly surface: Surface, private readonly options: ControllerOptions = {}) {
    this.state = { view: initialView(), committed: [], epoch: 0, printed: 0, queue: [], running: false, panels: { tasks: false, threads: false } };
    this.published = this.state;
  }

  // ── store for React ───────────────────────────────────────────────────

  readonly getState = (): TuiState => this.published;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private set(patch: Partial<TuiState>, now = false): void {
    this.state = { ...this.state, ...patch };
    if (now) return this.flush();
    if (this.timer || this.stopped) return;
    this.timer = setTimeout(() => this.flush(), 16);
  }

  private flush(): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
    if (this.published === this.state) return;
    this.published = this.state;
    for (const listener of [...this.listeners]) listener();
  }

  // ── lifecycle ─────────────────────────────────────────────────────────

  /** Fold what the stream already holds, then follow it. */
  start(initialPrompt?: string): void {
    for (const event of this.surface.events.history()) this.onEvent(event);
    this.unsubscribe = this.surface.events.on((event) => this.onEvent(event));
    this.flush();
    if (initialPrompt?.trim()) void this.submit(initialPrompt);
  }

  /** Stop following events and abort the running turn. Idempotent. */
  stop(): void {
    if (this.stopped) return;
    this.flush();
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
    this.queue.length = 0;
    if (this.active) {
      this.active.abort();
      this.surface.interactions.cancelAll("The terminal interface was closed.");
    }
    this.listeners.clear();
  }

  /** Resolves once the running turn (if any) has settled, or after `ms`. */
  async settled(ms = 5000): Promise<void> {
    if (!this.running) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([this.running, new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); })]);
    if (timer) clearTimeout(timer);
  }

  // ── events ────────────────────────────────────────────────────────────

  private note(text: string, tone: "info" | "warn" | "error" = "info", title?: string): DisplayItem {
    return { key: `n${++this.noteCounter}`, kind: "note", tone, text, ...(title ? { title } : {}) };
  }

  private print(...items: DisplayItem[]): void {
    if (items.length) this.set({ committed: [...this.state.committed, ...items] });
  }

  /** Move settled root entries to the printed part; all of them with `flush`. */
  private commitRoot(view: EventView, flush: boolean): DisplayItem[] {
    const root = view.rootThread;
    const thread = root ? view.threads[root] : undefined;
    if (!root || !thread) return [];
    const { ready, last } = advance(thread.transcript, this.cursor, flush);
    this.cursor = last;
    return ready.filter(isVisible).map((entry) => ({ key: `e${entry.seq}`, kind: "entry" as const, thread: root, entry }));
  }

  private onEvent(event: LetherEvent): void {
    const reduced = reduce(this.state.view, event);
    if (reduced === this.state.view) return;
    // The event stream reports the mode the session started in; /mode changes it later.
    const live = this.surface.lether.root.mode;
    const view = reduced.mode !== undefined && reduced.mode !== live ? { ...reduced, mode: live } : reduced;
    const root = view.rootThread;
    const onRoot = root !== undefined && "thread" in event && event.thread === root;
    const ended = onRoot && (event.type === "turn.finished" || event.type === "turn.failed");
    const items = this.commitRoot(view, ended);
    const patch: Partial<TuiState> = { view, printed: this.cursor };

    switch (event.type) {
      case "turn.started":
        if (onRoot && event.source === "user") this.turnStartSeq = event.seq;
        break;
      case "turn.finished":
        if (onRoot) {
          const summary = turnSummary(view, event.thread, this.turnStartSeq);
          if (summary) {
            items.push({ key: `t${event.seq}`, kind: "turn", summary });
            patch.lastSummary = summary;
          }
        }
        break;
      case "turn.failed":
        if (onRoot) {
          const summary: TurnSummary = {
            thread: event.thread, complete: false, rounds: 0, problems: [], questions: [], verified: [], failedChecks: [],
            ...(event.aborted ? { aborted: true } : { failed: event.error }),
          };
          patch.lastSummary = summary;
        }
        break;
      case "notification":
        // Approvals, questions and turn ends have their own display.
        if (!["approval", "question", "turn-finished", "worktrees-kept"].includes(event.kind)) items.push(this.note(event.text, "info", `Notice (${event.kind})`));
        break;
      case "worktrees.kept":
        items.push(this.note(event.worktrees.map((kept) => `${kept.name} (${kept.branch}) at ${kept.path}`).join("\n"), "warn", "Worktrees kept with unintegrated work"));
        break;
      case "external.change":
        items.push(this.note(event.kind === "branch"
          ? `The branch changed outside Lether: ${event.previous ?? "?"} → ${event.branch ?? "?"}`
          : `Files changed outside Lether: ${event.paths.slice(0, 5).join(", ")}${event.paths.length > 5 || event.more ? ` and ${event.paths.length - 5 + (event.more ?? 0)} more` : ""}`, "info"));
        break;
      case "flag.raised":
        items.push(this.note(`${event.kind}: ${event.path} — ${event.detail}`, "warn", "Check flag"));
        break;
      case "dropped":
        items.push(this.note(`${event.count} events were dropped; the display may be missing some of them.`, "warn"));
        break;
      case "session.disposed":
        items.push(this.note("The session ended.", "info"));
        break;
      default:
        break;
    }
    if (items.length) patch.committed = [...this.state.committed, ...items];
    this.set(patch);
  }

  // ── prompts and turns ─────────────────────────────────────────────────

  /** A line from the prompt: a built-in, a project command, or a prompt for the agent (queued while a turn runs). */
  async submit(raw: string): Promise<void> {
    const text = raw.trim();
    if (!text || this.stopped) return;
    const slash = parseSlash(text);
    if (slash && isBuiltin(slash.name)) return this.builtin(slash.name, slash.args);
    this.queue.push({ label: text, text });
    this.set({ queue: this.queue.map(({ label }) => ({ label })) }, true);
    this.kick();
  }

  private kick(): void {
    if (this.running || this.stopped || !this.queue.length) return;
    this.running = this.pump().catch(() => undefined).finally(() => {
      this.running = undefined;
      // A prompt submitted while the loop was finishing.
      this.kick();
    });
  }

  /** Run queued prompts one after another until the queue is empty. */
  private async pump(): Promise<void> {
    while (!this.stopped) {
      const next = this.queue.shift();
      this.set({ queue: this.queue.map(({ label }) => ({ label })) });
      if (!next) break;
      let prompt = next.text;
      if (parseSlash(next.text)) {
        // Expanded when it is its turn, so a command's inline shell sees the files as they are then.
        const expansion = await this.surface.assembled.expand(next.text).catch((cause: unknown) => ({ prompt: "", notRun: [], error: cause instanceof Error ? cause.message : String(cause) }));
        if (!expansion) {
          this.print(this.note(`Unknown command ${next.text.split(/\s/)[0]}. /help lists the commands.`, "error"));
          continue;
        }
        if (expansion.error) {
          this.print(this.note(expansion.error, "error", `${next.text.split(/\s/)[0]} was not sent`));
          continue;
        }
        if (expansion.notRun.length) this.print(this.note(expansion.notRun.map((command) => `not run: ${command}`).join("\n"), "warn", "Inline commands left out"));
        prompt = expansion.prompt;
      }
      const controller = new AbortController();
      this.active = controller;
      this.set({ running: true, turnStartedAt: Date.now(), notice: undefined }, true);
      let cutOff: string | undefined;
      try {
        cutOff = (await this.surface.lether.run(prompt, controller.signal)).cutOff;
      } catch (cause) {
        if (!controller.signal.aborted && !this.stopped) this.print(this.note(cause instanceof Error ? cause.message : String(cause), "error", "The turn failed"));
      } finally {
        this.active = undefined;
        if (!this.stopped) {
          const items = this.commitRoot(this.state.view, true);
          if (controller.signal.aborted) items.push(this.note("Interrupted.", "warn"));
          else if (cutOff) items.push(this.note(`The model's reply was cut off at its output limit (${cutOff}), so the turn ended unfinished. Start lether with a higher --max-output-tokens, or ask for the work in smaller steps.`, "warn", "Reply cut off"));
          this.set({ running: false, turnStartedAt: undefined, printed: this.cursor, committed: [...this.state.committed, ...items] }, true);
        }
      }
    }
  }

  /** Abort the running turn; true when one was running. Pending approvals and questions are cancelled with it. */
  interrupt(): boolean {
    if (!this.active) return false;
    this.active.abort();
    this.surface.interactions.cancelAll("The user interrupted the turn.");
    return true;
  }

  isRunning(): boolean {
    return this.active !== undefined;
  }

  // ── approvals and questions ───────────────────────────────────────────

  approve(id: string, decision: "allow" | "allow-always" | "deny", note?: string): void {
    const approval = this.state.view.approvals.find((item) => item.id === id);
    const result = this.surface.interactions.respond(id, { decision, ...(note?.trim() ? { note: note.trim() } : {}) });
    if (!result.ok) {
      this.print(this.note(result.error, "error"));
      return;
    }
    if (decision === "allow-always" && approval) {
      const saved: string[] = [];
      const failed: string[] = [];
      for (const rule of approval.alwaysAllow) {
        const written = this.surface.assembled.alwaysAllow(rule);
        if (written.ok) saved.push(rule);
        else failed.push(`${rule}: ${written.error ?? "not saved"}`);
      }
      if (saved.length) this.print(this.note(`Saved to .lether/settings.local.json: ${saved.join(", ")}`, "info", "Always allowed"));
      if (failed.length) this.print(this.note(failed.join("\n"), "error", "Rule not saved"));
    }
  }

  answer(id: string, answer: string | undefined): void {
    const result = this.surface.interactions.respond(id, answer?.trim() ? { answer: answer.trim() } : {});
    if (!result.ok) this.print(this.note(result.error, "error"));
  }

  // ── local UI ──────────────────────────────────────────────────────────

  toggle(panel: "tasks" | "threads"): void {
    this.set({ panels: { ...this.state.panels, [panel]: !this.state.panels[panel] } }, true);
  }

  setNotice(notice: string | undefined): void {
    this.set({ notice }, true);
  }

  clear(): void {
    this.options.clearScreen?.();
    this.set({ committed: [], epoch: this.state.epoch + 1 }, true);
  }

  async confirmRewind(yes: boolean): Promise<void> {
    const confirm = this.state.confirm;
    if (!confirm) return;
    this.set({ confirm: undefined }, true);
    if (!yes) return this.print(this.note("Rewind cancelled; nothing was changed.", "info"));
    if (this.active) return this.print(this.note("A turn started meanwhile; rewind not applied.", "error"));
    try {
      const result = await this.surface.lether.rewind(confirm.checkpoint);
      this.print(this.note(result.applied
        ? `Files restored to ${confirm.checkpoint}: ${result.changes.length} path(s) changed. The conversation is unchanged.${result.undo ? ` The files as they were are kept as ${result.undo.id}: /rewind ${result.undo.id} undoes this.` : ""}`
        : `The files already match ${confirm.checkpoint}; nothing changed.`, "info", "Rewind"));
    } catch (cause) {
      this.print(this.note(cause instanceof Error ? cause.message : String(cause), "error", "Rewind failed"));
    }
  }

  // ── built-in commands ─────────────────────────────────────────────────

  private async builtin(name: string, args: string): Promise<void> {
    const view = this.state.view;
    switch (name) {
      case "help": {
        const project = projectHints(this.surface.assembled.commands());
        const commands = [...BUILTINS, ...project].map((hint) => `/${hint.name}${hint.args ? ` ${hint.args}` : ""} — ${hint.description}${hint.source === "built-in" ? "" : ` (${hint.source})`}`);
        return this.print(this.note([...KEYS_HELP, "", ...commands].join("\n"), "info", "Help"));
      }
      case "mode": {
        const mode = this.surface.lether.root.mode;
        const wanted = args.trim();
        if (!wanted || wanted === mode) {
          return this.print(this.note(`The permission mode is ${mode}. /mode <name> changes it: ${MODES.join(", ")}.`, "info", "Mode"));
        }
        if (!(MODES as readonly string[]).includes(wanted)) {
          return this.print(this.note(`Unknown mode ${wanted}. Modes: ${MODES.join(", ")}.`, "error", "Mode"));
        }
        // The root thread's policy reads its mode on every call, so the change applies from the next call;
        // threads already started keep the mode they were given.
        this.surface.lether.root.mode = wanted as Mode;
        this.set({ view: { ...this.state.view, mode: wanted as Mode } });
        return this.print(this.note(`The permission mode is ${wanted} now (was ${mode}). It applies to this session's next calls.`, "info", "Mode"));
      }
      case "cost":
        return this.print(this.note(costReport(view), "info", "Cost"));
      case "tasks":
        return this.toggle("tasks");
      case "threads":
        return this.toggle("threads");
      case "focus": {
        const wanted = args.trim();
        if (!wanted) { this.set({ focus: undefined }, true); return; }
        const id = view.order.find((candidate) => candidate === wanted || view.threads[candidate]?.name === wanted || (wanted === "main" && candidate === view.rootThread));
        if (!id) return this.print(this.note(`No thread ${wanted}. Known: ${view.order.map((candidate) => threadLabel(view, candidate)).join(", ") || "none"}.`, "error"));
        this.set({ focus: id }, true);
        return;
      }
      case "result": {
        const n = args ? Number.parseInt(args, 10) : 1;
        const root = view.rootThread ? view.threads[view.rootThread] : undefined;
        const tools = (root?.transcript ?? []).filter((entry) => entry.kind === "tool").reverse();
        const entry = Number.isFinite(n) && n >= 1 ? tools[n - 1] : undefined;
        if (!entry || entry.kind !== "tool") return this.print(this.note(tools.length ? `There are ${tools.length} tool calls; /result 1 is the newest.` : "No tool calls yet.", "error"));
        const parts = toolParts(entry);
        return this.print(this.note([`${parts.status}${parts.detail ? `: ${parts.detail}` : ""}`, "", entry.preview || "(no output)"].join("\n"), "info", `${parts.tool} ${parts.args}`));
      }
      case "doctor": {
        this.set({ busy: "/doctor" }, true);
        try {
          const report = await this.surface.assembled.doctor();
          this.print(this.note(report.trimEnd(), "info", "Doctor"));
        } catch (cause) {
          this.print(this.note(cause instanceof Error ? cause.message : String(cause), "error", "Doctor failed"));
        } finally {
          this.set({ busy: undefined }, true);
        }
        return;
      }
      case "trust":
        return this.print(this.note(this.trustReport(), "info", "Trust"));
      case "rewind":
        return this.rewind(args.trim());
      case "clear":
        return this.clear();
      case "quit":
      case "exit":
        this.options.onQuit?.(0);
        return;
      default:
        return;
    }
  }

  private trustReport(): string {
    const trust = this.surface.assembled.trust;
    const what: Record<string, string> = {
      trusted: "trusted: what the project configures runs.",
      untrusted: "not trusted: nothing the project configures runs (its hooks, MCP servers, tools, allow rules and wider modes are withheld; its deny and ask rules apply).",
      changed: "changed since it was trusted: what it configures is withheld until it is trusted again.",
    };
    const lines = [`${trust.root} is ${what[trust.state] ?? trust.state}`];
    if (trust.items.length) {
      lines.push("", `What the project configures (${trust.items.length}):`);
      for (const item of trust.items.slice(0, 15)) lines.push(`  ${item.kind}: ${oneLine(item.detail || item.name)} (${item.source})`);
      if (trust.items.length > 15) lines.push(`  … and ${trust.items.length - 15} more`);
    } else {
      lines.push("The project configures nothing that needs trust.");
    }
    const { added, changed, removed } = trust.changes;
    if (added.length || changed.length || removed.length) {
      lines.push("", `Since it was trusted: ${added.length} added, ${changed.length} changed, ${removed.length} removed.`);
      for (const item of [...added, ...changed].slice(0, 10)) lines.push(`  ${item.kind}: ${oneLine(item.detail || item.name)}`);
    }
    if (trust.state !== "trusted") lines.push("", "Trust is decided when a session starts; this interface does not change it.");
    return lines.join("\n");
  }

  private async rewind(target: string): Promise<void> {
    const checkpoints = this.state.view.checkpoints;
    if (!target) {
      if (!checkpoints.length) return this.print(this.note("No checkpoints yet. One is taken before the first change of each turn.", "info", "Rewind"));
      const lines = checkpoints.map((checkpoint) => `${checkpoint.id}  before ${checkpoint.tool} in ${threadLabel(this.state.view, checkpoint.thread)} (${checkpoint.commit.slice(0, 8)})`);
      return this.print(this.note([...lines, "", "/rewind <id> shows what would change and asks before restoring."].join("\n"), "info", "Checkpoints"));
    }
    if (this.active) return this.print(this.note("A turn is running. Interrupt it (Esc) or wait, then rewind.", "error"));
    const id = /^\d+$/.test(target) ? `C${target}` : target.toUpperCase();
    try {
      const preview = await this.surface.lether.rewind(id, { dryRun: true });
      if (!preview.changes.length) return this.print(this.note(`The files already match ${id}; nothing to restore.`, "info", "Rewind"));
      this.set({ confirm: { checkpoint: id, changes: preview.changes, diff: headLines(preview.diff, 40).lines.join("\n") } }, true);
    } catch (cause) {
      this.print(this.note(cause instanceof Error ? cause.message : String(cause), "error", "Rewind"));
    }
  }
}
