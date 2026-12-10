/**
 * The pieces of the screen. Each takes plain data (from the view model) and
 * the terminal width; none reads the session directly.
 */
import { Box, Text } from "ink";
import Spinner from "ink-spinner";
import { useEffect, useState, type ReactNode } from "react";
import type { EventView, ThreadView, TranscriptEntry, events } from "lether";
import { completions, type CommandHint } from "./commands.js";
import { layout, type EditorState } from "./editor.js";
import { cacheShare, diffSummary, fitSegments, formatElapsed, formatTokens, headLines, oneLine, percent, shortPath, tailLines, truncate } from "./format.js";
import {
  lastActivity, locationParts, pendingWorktrees, runningNow, taskRows, threadLabel, threadRows, toolParts, toolTone, turnHeadline,
  type DisplayItem, type TurnSummary,
} from "./model.js";
import { paint, useTheme } from "./theme.js";
import type { RewindConfirm, TuiState } from "./controller.js";

type ApprovalView = events.ApprovalView;
type QuestionView = events.QuestionView;

const MARK = { ok: "✓", failed: "✗", denied: "⊘", pending: "•" } as const;

/** Lines of a block of text, indented, cut to `max` lines with a count of the rest. */
function Lines({ text, max, indent = 2, dim = false, color }: { text: string; max: number; indent?: number; dim?: boolean; color?: string | undefined }): ReactNode {
  const { lines, hidden } = headLines(text, max);
  return (
    <Box flexDirection="column" paddingLeft={indent}>
      {lines.map((line, index) => <Text key={index} dimColor={dim} {...(color ? { color } : {})}>{line || " "}</Text>)}
      {hidden > 0 ? <Text dimColor>… {hidden} more line{hidden === 1 ? "" : "s"}</Text> : null}
    </Box>
  );
}

export function ToolLine({ entry, width, live = false }: { entry: Extract<TranscriptEntry, { kind: "tool" }>; width: number; live?: boolean }): ReactNode {
  const theme = useTheme();
  const tone = toolTone(entry);
  const parts = toolParts(entry);
  const color = paint(theme, tone === "pending" ? "pending" : tone);
  const head = `${parts.tool} ${parts.args}`.trim();
  const tail = [parts.status === "ok" ? "" : parts.status, parts.detail ?? "", parts.duration ?? ""].filter(Boolean).join(" · ");
  const line = truncate(`${head}${tail ? `  ${tail}` : ""}`, Math.max(10, width - 3));
  const showPreview = (tone === "failed") && entry.preview && oneLine(entry.preview) !== parts.detail;
  return (
    <Box flexDirection="column">
      <Box>
        <Text {...(color ? { color } : {})}>{live && tone === "pending" ? <Spinner type="dots" /> : MARK[tone]} </Text>
        <Text wrap="truncate-end">{line}</Text>
      </Box>
      {showPreview ? <Lines text={entry.preview!} max={4} indent={2} dim /> : null}
    </Box>
  );
}

export function EntryView({ entry, width, live = false }: { entry: TranscriptEntry; width: number; live?: boolean }): ReactNode {
  const theme = useTheme();
  switch (entry.kind) {
    case "user": {
      const { lines, hidden } = headLines(entry.text, 8);
      return (
        <Box flexDirection="column" marginTop={1}>
          {lines.map((line, index) => (
            <Text key={index} bold {...(paint(theme, "user") ? { color: paint(theme, "user")! } : {})}>{index === 0 ? (entry.source === "brief" ? "brief › " : "› ") : "  "}{line}</Text>
          ))}
          {hidden > 0 ? <Text dimColor>  … {hidden} more line{hidden === 1 ? "" : "s"}</Text> : null}
        </Box>
      );
    }
    case "assistant": {
      if (live) {
        const { lines, hidden } = tailLines(entry.text, 20);
        return (
          <Box flexDirection="column">
            {hidden > 0 ? <Text dimColor>… {hidden} earlier line{hidden === 1 ? "" : "s"}</Text> : null}
            <Text>{lines.join("\n")}{entry.streaming ? "▍" : ""}</Text>
          </Box>
        );
      }
      return (
        <Box flexDirection="column">
          <Text>{entry.text.trimEnd()}</Text>
          {entry.truncated ? <Text dimColor>(the reply was cut at its size limit)</Text> : null}
        </Box>
      );
    }
    case "tool":
      return <ToolLine entry={entry} width={width} live={live} />;
    case "gate": {
      const color = paint(theme, "warn");
      return (
        <Box flexDirection="column">
          <Text {...(color ? { color } : {})}>⟳ completion gate sent the turn back:</Text>
          <Lines text={entry.text} max={4} dim />
        </Box>
      );
    }
    case "report":
      return (
        <Box flexDirection="column">
          <Text>↳ report from {entry.from} ({entry.status})</Text>
          <Lines text={entry.body} max={6} dim />
        </Box>
      );
    case "notice":
      return <Text dimColor wrap="truncate-end">· {oneLine(entry.text)}</Text>;
  }
}

export function TurnView({ summary }: { summary: TurnSummary }): ReactNode {
  const theme = useTheme();
  const good = summary.complete && !summary.failed && !summary.aborted && !summary.stopped;
  const color = paint(theme, good ? "ok" : summary.questions.length ? "warn" : "failed");
  const unverified = [...summary.failedChecks, ...summary.problems];
  return (
    <Box flexDirection="column" marginBottom={1}>
      <Text {...(color ? { color } : {})}>{good ? "✓" : "!"} {turnHeadline(summary)}</Text>
      {summary.verified.length ? <Text dimColor wrap="wrap">  verified: {summary.verified.join("; ")}</Text> : null}
      {unverified.length ? <Lines text={unverified.map((line) => `not verified: ${line}`).join("\n")} max={6} /> : null}
      {!summary.verified.length && !unverified.length && !summary.failed && !summary.aborted ? <Text dimColor>  nothing was verified by a check this turn</Text> : null}
      {summary.questions.length ? <Lines text={summary.questions.map((question) => `question: ${question}`).join("\n")} max={4} /> : null}
    </Box>
  );
}

export function ItemView({ item, width }: { item: DisplayItem; width: number }): ReactNode {
  const theme = useTheme();
  if (item.kind === "entry") return <EntryView entry={item.entry} width={width} />;
  if (item.kind === "turn") return <TurnView summary={item.summary} />;
  const color = item.tone === "info" ? undefined : paint(theme, item.tone === "error" ? "error" : "warn");
  return (
    <Box flexDirection="column" marginTop={item.title ? 1 : 0}>
      {item.title ? <Text bold {...(color ? { color } : {})}>{item.tone === "error" ? "✗ " : ""}{item.title}</Text> : null}
      <Text {...(color && !item.title ? { color } : {})}>{item.title ? "" : item.tone === "error" ? "✗ " : ""}{item.text}</Text>
    </Box>
  );
}

/** Running child threads, indented under the turn that started them. */
export function ChildThreads({ view, width }: { view: EventView; width: number }): ReactNode {
  const { children } = runningNow(view);
  if (!children.length) return null;
  const shown = children.slice(0, 4);
  return (
    <Box flexDirection="column">
      {shown.map(({ thread, depth }) => (
        <Text key={thread.id} dimColor wrap="truncate-end">
          {truncate(`${"  ".repeat(depth)}↳ ${threadLabel(view, thread.id)} · ${thread.status === "unknown" ? thread.turn : thread.status} · ${formatTokens(thread.tokens)} tok · ${lastActivity(thread)}`, width - 1)}
        </Text>
      ))}
      {children.length > shown.length ? <Text dimColor>  … and {children.length - shown.length} more (/threads)</Text> : null}
    </Box>
  );
}

function Panel({ title, width, children }: { title: string; width: number; children: ReactNode }): ReactNode {
  return (
    <Box flexDirection="column" borderStyle="round" paddingX={1} width={Math.max(20, width)}>
      <Text bold>{title}</Text>
      {children}
    </Box>
  );
}

export function TasksPanel({ view, width }: { view: EventView; width: number }): ReactNode {
  const theme = useTheme();
  const tasks = view.ledger?.tasks ?? [];
  const rows = taskRows(tasks);
  const shown = rows.slice(0, 12);
  const inner = Math.max(10, width - 4);
  return (
    <Panel title={`Tasks${view.ledger ? ` (revision ${view.ledger.revision})` : ""}`} width={width}>
      {!rows.length ? <Text dimColor>No tasks yet.</Text> : null}
      {shown.map((row) => {
        const color = row.status === "completed" ? paint(theme, "ok") : row.status === "blocked" ? paint(theme, "warn") : row.status === "in_progress" ? paint(theme, "pending") : undefined;
        return (
          <Box key={row.id} flexDirection="column">
            <Text wrap="truncate-end" {...(color ? { color } : {})}>{truncate(row.text, inner)}</Text>
            {row.needs ? <Text dimColor wrap="truncate-end">{truncate(`    ${row.needs}`, inner)}</Text> : null}
          </Box>
        );
      })}
      {rows.length > shown.length ? <Text dimColor>… and {rows.length - shown.length} more</Text> : null}
    </Panel>
  );
}

export function ThreadsPanel({ view, width }: { view: EventView; width: number }): ReactNode {
  const rows = threadRows(view);
  const worktrees = pendingWorktrees(view);
  const inner = Math.max(10, width - 4);
  return (
    <Panel title="Threads" width={width}>
      {!rows.length ? <Text dimColor>No threads yet.</Text> : null}
      {rows.slice(0, 15).map((row) => <Text key={row.id} wrap="truncate-end">{truncate(`${"  ".repeat(row.depth)}${row.text}`, inner)}</Text>)}
      {rows.length > 15 ? <Text dimColor>… and {rows.length - 15} more</Text> : null}
      {worktrees.length ? <Text bold>Worktrees with work not integrated</Text> : null}
      {worktrees.slice(0, 6).map((line) => <Text key={line} wrap="truncate-end">{truncate(`  ${line}`, inner)}</Text>)}
    </Panel>
  );
}

export function FocusPanel({ thread, view, width }: { thread: ThreadView; view: EventView; width: number }): ReactNode {
  const entries = thread.transcript.slice(-12);
  const inner = Math.max(10, width - 4);
  return (
    <Panel title={`Thread ${threadLabel(view, thread.id)} · ${thread.status} · /focus to close`} width={width}>
      {thread.goal ? <Text dimColor wrap="truncate-end">{truncate(`goal: ${oneLine(thread.goal)}`, inner)}</Text> : null}
      {entries.map((entry) => entry.kind === "tool"
        ? <ToolLine key={entry.seq} entry={entry} width={inner} />
        : <Text key={entry.seq} wrap="truncate-end">{truncate(`${entry.kind === "user" ? "› " : entry.kind === "assistant" ? "" : "· "}${oneLine(entry.kind === "report" ? `report from ${entry.from}: ${entry.body}` : entry.text)}`, inner)}</Text>)}
    </Panel>
  );
}

const APPROVAL_CHOICES = ["allow", "allow-always", "deny", "deny-note"] as const;
export type ApprovalChoice = (typeof APPROVAL_CHOICES)[number];

export function approvalChoices(approval: ApprovalView): ApprovalChoice[] {
  return APPROVAL_CHOICES.filter((choice) => choice !== "allow-always" || approval.alwaysAllow.length > 0);
}

export function ApprovalDialog({ approval, index, total, view, selected, note, width }: {
  approval: ApprovalView; index: number; total: number; view: EventView; selected: number; note?: EditorState | undefined; width: number;
}): ReactNode {
  const theme = useTheme();
  const inner = Math.max(10, width - 4);
  const diff = diffSummary(approval.tool, approval.input, 8);
  const choices = approvalChoices(approval);
  const label = (choice: ApprovalChoice): string => {
    switch (choice) {
      case "allow": return "Allow once (y)";
      case "allow-always": return `Always allow (a): ${approval.alwaysAllow.join(", ")}`;
      case "deny": return "Deny (n)";
      case "deny-note": return "Deny with a note to the model (d)";
    }
  };
  const accent = paint(theme, "warn");
  return (
    <Box flexDirection="column" borderStyle="round" paddingX={1} width={Math.max(20, width)} {...(accent ? { borderColor: accent } : {})}>
      <Text bold wrap="truncate-end">{truncate(`Approval${total > 1 ? ` ${index + 1} of ${total}` : ""} · ${threadLabel(view, approval.thread)} · ${approval.tool}`, inner)}</Text>
      <Text wrap="wrap">{approval.description}</Text>
      {approval.command !== undefined ? <Text wrap="wrap">$ {approval.command}</Text> : null}
      {approval.command === undefined && approval.paths.length > 0 && !approval.paths.every((path) => approval.description.includes(path)) ? <Text wrap="wrap">paths: {approval.paths.slice(0, 8).join(", ")}{approval.paths.length > 8 ? ` and ${approval.paths.length - 8} more` : ""}</Text> : null}
      {diff.lines.map((line, at) => {
        const color = line.startsWith("+") ? paint(theme, "ok") : line.startsWith("-") ? paint(theme, "failed") : undefined;
        return <Text key={at} wrap="truncate-end" {...(color ? { color } : {})}>{truncate(line, inner)}</Text>;
      })}
      {diff.hidden ? <Text dimColor>… {diff.hidden} more line{diff.hidden === 1 ? "" : "s"}</Text> : null}
      <Text dimColor wrap="wrap">why: {approval.reason}{approval.rule ? ` (rule ${approval.rule})` : ""}</Text>
      {!approval.alwaysAllow.length && approval.alwaysAllowNote ? <Text dimColor wrap="wrap">no always-allow rule: {approval.alwaysAllowNote}</Text> : null}
      {note ? (
        <Box flexDirection="column">
          <Text>Note to the model (Enter denies with it, Esc goes back):</Text>
          <EditorView editor={note} prompt="> " width={inner} />
        </Box>
      ) : choices.map((choice, at) => (
        <Text key={choice} wrap="truncate-end" {...(at === selected ? { bold: true } : { dimColor: false })}>{truncate(`${at === selected ? "› " : "  "}${label(choice)}`, inner)}</Text>
      ))}
    </Box>
  );
}

export function QuestionDialog({ question, index, total, view, editor, width }: {
  question: QuestionView; index: number; total: number; view: EventView; editor: EditorState; width: number;
}): ReactNode {
  const theme = useTheme();
  const inner = Math.max(10, width - 4);
  const accent = paint(theme, "accent");
  return (
    <Box flexDirection="column" borderStyle="round" paddingX={1} width={Math.max(20, width)} {...(accent ? { borderColor: accent } : {})}>
      <Text bold wrap="truncate-end">{truncate(`Question${total > 1 ? ` ${index + 1} of ${total}` : ""} · ${threadLabel(view, question.thread)}`, inner)}</Text>
      <Text wrap="wrap">{question.question}</Text>
      {question.options.map((option, at) => <Text key={at} wrap="truncate-end">{truncate(`  ${at + 1}. ${option}`, inner)}</Text>)}
      <EditorView editor={editor} prompt="answer › " width={inner} />
      <Text dimColor wrap="truncate-end">{truncate(question.options.length ? "Enter answers · a number picks an option · Esc skips" : "Enter answers · Esc skips", inner)}</Text>
    </Box>
  );
}

export function RewindDialog({ confirm, width }: { confirm: RewindConfirm; width: number }): ReactNode {
  const inner = Math.max(10, width - 4);
  return (
    <Box flexDirection="column" borderStyle="round" paddingX={1} width={Math.max(20, width)}>
      <Text bold>Restore the files to {confirm.checkpoint}? The conversation is not changed.</Text>
      {confirm.changes.slice(0, 12).map((change) => <Text key={change} wrap="truncate-end">{truncate(`  ${change}`, inner)}</Text>)}
      {confirm.changes.length > 12 ? <Text dimColor>  … and {confirm.changes.length - 12} more</Text> : null}
      <Text>y restores · n or Esc cancels</Text>
    </Box>
  );
}

/** The prompt text with a visible cursor (inverse), one row per line. */
export function EditorView({ editor, prompt, width, placeholder, dim = false }: { editor: EditorState; prompt: string; width: number; placeholder?: string; dim?: boolean }): ReactNode {
  const { lines, row, column } = layout(editor);
  const pad = " ".repeat(prompt.length);
  if (!editor.text && placeholder) {
    return (
      <Box>
        <Text dimColor={dim}>{prompt}</Text>
        <Text inverse> </Text>
        <Text dimColor wrap="truncate-end">{truncate(placeholder, Math.max(5, width - prompt.length - 2))}</Text>
      </Box>
    );
  }
  return (
    <Box flexDirection="column">
      {lines.map((line, at) => {
        if (at !== row) return <Text key={at} dimColor={dim} wrap="wrap">{at === 0 ? prompt : pad}{line}</Text>;
        const chars = [...line.slice(0, column)];
        const rest = [...line.slice(column)];
        return (
          <Text key={at} dimColor={dim} wrap="wrap">
            {at === 0 ? prompt : pad}{chars.join("")}<Text inverse>{rest[0] ?? " "}</Text>{rest.slice(1).join("")}
          </Text>
        );
      })}
    </Box>
  );
}

export function Completions({ text, hints, width }: { text: string; hints: ReadonlyArray<CommandHint>; width: number }): ReactNode {
  const matches = completions(text, hints);
  if (!matches.length) return null;
  return (
    <Box flexDirection="column">
      {matches.map((hint) => (
        <Text key={hint.name} dimColor wrap="truncate-end">{truncate(`  /${hint.name}${hint.args ? ` ${hint.args}` : ""} — ${hint.description}`, width - 1)}</Text>
      ))}
    </Box>
  );
}

export function QueueView({ queue, width }: { queue: TuiState["queue"]; width: number }): ReactNode {
  if (!queue.length) return null;
  return (
    <Box flexDirection="column">
      <Text dimColor>queued ({queue.length}), sent when the turn ends:</Text>
      {queue.slice(0, 3).map((item, at) => <Text key={at} dimColor wrap="truncate-end">{truncate(`  ${at + 1}. ${oneLine(item.label)}`, width - 1)}</Text>)}
      {queue.length > 3 ? <Text dimColor>  … and {queue.length - 3} more</Text> : null}
    </Box>
  );
}

function Elapsed({ since }: { since: number }): ReactNode {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <>{formatElapsed(now - since)}</>;
}

/** The two status lines: where and on what model; usage and what is running (or how the last turn ended). */
export function StatusBar({ state, modelLabel, width }: { state: TuiState; modelLabel: string; width: number }): ReactNode {
  const theme = useTheme();
  const { view } = state;
  const location = locationParts(view);
  const line1 = fitSegments([
    { text: location.cwd ? shortPath(location.cwd, Math.max(12, Math.floor(width / 2))) : "", priority: 1 },
    { text: location.branch ? `⎇ ${location.branch}` : "", priority: 3 },
    { text: location.mode ? `mode ${location.mode}` : "", priority: 2 },
    { text: modelLabel, priority: 4 },
  ], width - 1);
  const usage = view.usage.total;
  const usageText = `${formatTokens(usage.tokensIn)}↑ ${formatTokens(usage.tokensOut)}↓ cache ${percent(cacheShare(usage))}`;
  const waiting = view.approvals.length + view.questions.length;
  const { tools, children } = runningNow(view);
  let context: string;
  if (state.running) {
    const doing = waiting ? `waiting on you (${waiting})` : tools.length ? tools[0]! : children.length ? `${children.length} thread${children.length === 1 ? "" : "s"} working` : "thinking";
    context = doing;
  } else if (state.busy) {
    context = `${state.busy}…`;
  } else if (state.lastSummary) {
    const summary = state.lastSummary;
    context = `${turnHeadline(summary)}${summary.verified.length ? ` verified ${summary.verified.length}` : ""}${summary.problems.length + summary.failedChecks.length ? ` · ${summary.problems.length + summary.failedChecks.length} not verified` : ""}`;
  } else {
    context = "ready";
  }
  const restWidth = Math.max(10, width - 1 - (state.running ? 12 : 0));
  const line2 = fitSegments([
    { text: context, priority: 1 },
    { text: usageText, priority: 2 },
  ], restWidth, " │ ");
  const running = state.running && state.turnStartedAt !== undefined;
  const pending = paint(theme, "pending");
  return (
    <Box flexDirection="column">
      <Text dimColor wrap="truncate-end">{line1}</Text>
      <Box>
        {running ? <Text {...(pending ? { color: pending } : {})}><Spinner type="dots" /> <Elapsed since={state.turnStartedAt!} /> </Text> : null}
        <Text wrap="truncate-end">{line2}</Text>
      </Box>
    </Box>
  );
}
