/**
 * The terminal interface: finished transcript lines are printed once through
 * `<Static>`; only the live part (the running reply, running tools, panels,
 * dialogs, the prompt and the status lines) is redrawn.
 */
import { Box, Static, Text, useApp, useInput, useStdout } from "ink";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Surface } from "lether";
import { complete, projectHints } from "./commands.js";
import {
  ApprovalDialog, ChildThreads, Completions, EditorView, EntryView, FocusPanel, ItemView, QuestionDialog, QueueView, RewindDialog, StatusBar,
  TasksPanel, ThreadsPanel, approvalChoices, type ApprovalChoice,
} from "./components.js";
import { TuiController } from "./controller.js";
import {
  backspace, deleteForward, down, editorOf, emptyEditor, end, historyDown, historyUp, home, insert, killToStart, killWord, left, remember, right, up,
  type EditorState, type History,
} from "./editor.js";
import { isVisible } from "./model.js";
import { ThemeContext } from "./theme.js";

export interface AppProps {
  surface: Surface;
  modelLabel: string;
  initialPrompt?: string;
  /** Called once, with the exit code, when the user quits. */
  onExit?: (code: number) => void;
  /** Override the terminal width (tests). */
  columns?: number;
  /** False draws without colour (NO_COLOR). */
  color?: boolean;
  /** Wipe the terminal for /clear. */
  clearScreen?: () => void;
  /** Receives the controller once made (tests, and `runTui` for a clean stop). */
  onController?: (controller: TuiController) => void;
}

/** Two Ctrl+C presses this close together quit even while a turn is stopping. */
const DOUBLE_PRESS_MS = 3000;

type Key = Parameters<Parameters<typeof useInput>[0]>[1];

/** Line editing shared by the prompt, an answer and a note; undefined when the key is not an edit. */
function edit(current: EditorState, input: string, key: Key): EditorState | undefined {
  if (key.leftArrow) return left(current);
  if (key.rightArrow) return right(current);
  if (key.home || (key.ctrl && input === "a")) return home(current);
  if (key.end || (key.ctrl && input === "e")) return end(current);
  // Most terminals send DEL (0x7f) for Backspace, which Ink names "delete".
  if (key.backspace || key.delete) return backspace(current);
  if (key.ctrl && input === "d") return deleteForward(current);
  if (key.ctrl && input === "u") return killToStart(current);
  if (key.ctrl && input === "w") return killWord(current);
  if (input && !key.ctrl && !key.meta && !key.tab && !key.upArrow && !key.downArrow) return insert(current, input);
  return undefined;
}

/** State whose newest value is readable at once through the ref, before React re-renders. */
function useRefState<T>(initial: T): [T, (next: T) => void, { readonly current: T }] {
  const [value, setValue] = useState(initial);
  const ref = useRef(initial);
  const set = useCallback((next: T) => { ref.current = next; setValue(next); }, []);
  return [value, set, ref];
}

function useColumns(override?: number): number {
  const { stdout } = useStdout();
  const [columns, setColumns] = useState(() => stdout.columns || 80);
  useEffect(() => {
    if (override !== undefined) return;
    const update = () => setColumns(stdout.columns || 80);
    stdout.on("resize", update);
    return () => { stdout.off("resize", update); };
  }, [stdout, override]);
  return Math.max(20, override ?? columns);
}

interface ApprovalUi { id?: string; index: number; note?: EditorState }
interface AnswerUi { id?: string; editor: EditorState }

export function App(props: AppProps): ReactNode {
  const { surface, modelLabel } = props;
  const { exit } = useApp();
  const exited = useRef(false);
  const onExit = props.onExit;
  const quit = useCallback((code: number) => {
    if (exited.current) return;
    exited.current = true;
    onExit?.(code);
    exit();
  }, [exit, onExit]);
  const quitRef = useRef(quit);
  quitRef.current = quit;

  const [controller] = useState(() => new TuiController(surface, {
    onQuit: (code) => quitRef.current(code),
    ...(props.clearScreen ? { clearScreen: props.clearScreen } : {}),
  }));
  const startedWith = useRef({ onController: props.onController, initialPrompt: props.initialPrompt });
  useEffect(() => {
    startedWith.current.onController?.(controller);
    controller.start(startedWith.current.initialPrompt);
    return () => controller.stop();
  }, [controller]);

  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
  const { view } = state;
  const width = useColumns(props.columns);
  const theme = useMemo(() => ({ color: props.color ?? true }), [props.color]);

  // Keys can arrive faster than React re-renders, so the handler reads refs and the controller, never a stale closure.
  const [editor, setEditor, editorRef] = useRefState<EditorState>(emptyEditor);
  const [, setHistory, historyRef] = useRefState<History>({ items: [] });
  const [answer, setAnswer, answerRef] = useRefState<AnswerUi>({ editor: emptyEditor });
  const [approvalUi, setApprovalUi, approvalUiRef] = useRefState<ApprovalUi>({ index: 0 });
  const lastCtrlC = useRef(0);

  const approval = view.approvals[0];
  const question = approval ? undefined : view.questions[0];
  const hints = useMemo(() => projectHints(surface.assembled.commands()), [surface]);

  const handleCtrlC = (): void => {
    const now = Date.now();
    const again = now - lastCtrlC.current < DOUBLE_PRESS_MS;
    lastCtrlC.current = now;
    if (controller.isRunning() && !again) {
      controller.interrupt();
      controller.setNotice("Interrupting. Press Ctrl+C again to quit.");
      return;
    }
    quit(0);
  };

  useInput((input, key) => {
    if (key.ctrl && input === "c") return handleCtrlC();
    const current = controller.getState();
    const pendingApproval = current.view.approvals[0];
    const pendingQuestion = pendingApproval ? undefined : current.view.questions[0];

    if (current.confirm) {
      if (input === "y" || input === "Y") void controller.confirmRewind(true);
      else if (input === "n" || input === "N" || key.escape) void controller.confirmRewind(false);
      return;
    }

    if (pendingApproval) {
      // The choice and the note belong to one request; the next request starts fresh.
      const ui: ApprovalUi = approvalUiRef.current.id === pendingApproval.id ? approvalUiRef.current : { id: pendingApproval.id, index: 0 };
      const choices = approvalChoices(pendingApproval);
      if (ui.note) {
        if (key.escape) return setApprovalUi({ id: pendingApproval.id, index: ui.index });
        if (key.return) {
          controller.approve(pendingApproval.id, "deny", ui.note.text);
          return setApprovalUi({ index: 0 });
        }
        const note = edit(ui.note, input, key);
        if (note) setApprovalUi({ ...ui, note });
        return;
      }
      const decide = (picked: ApprovalChoice): void => {
        if (picked === "deny-note") return setApprovalUi({ id: pendingApproval.id, index: ui.index, note: emptyEditor });
        controller.approve(pendingApproval.id, picked);
      };
      if (key.upArrow) return setApprovalUi({ id: pendingApproval.id, index: (ui.index + choices.length - 1) % choices.length });
      if (key.downArrow || key.tab) return setApprovalUi({ id: pendingApproval.id, index: (ui.index + 1) % choices.length });
      if (key.return) return decide(choices[Math.min(ui.index, choices.length - 1)]!);
      if (key.escape) { if (controller.interrupt()) controller.setNotice("Interrupted."); return; }
      const byKey: Record<string, ApprovalChoice> = { y: "allow", a: "allow-always", n: "deny", d: "deny-note" };
      const picked = byKey[input.toLowerCase()];
      if (picked && choices.includes(picked)) decide(picked);
      return;
    }

    if (pendingQuestion) {
      const typed = answerRef.current.id === pendingQuestion.id ? answerRef.current.editor : emptyEditor;
      if (key.escape) { controller.answer(pendingQuestion.id, undefined); return; }
      if (key.return) { controller.answer(pendingQuestion.id, typed.text); return; }
      if (!typed.text && /^[1-9]$/.test(input)) {
        const option = pendingQuestion.options[Number(input) - 1];
        if (option) { controller.answer(pendingQuestion.id, option); return; }
      }
      const next = edit(typed, input, key);
      if (next) setAnswer({ id: pendingQuestion.id, editor: next });
      return;
    }

    const text = editorRef.current;
    if (key.escape) {
      if (controller.interrupt()) controller.setNotice("Interrupted.");
      else setEditor(emptyEditor);
      return;
    }
    if (key.ctrl && input === "t") return controller.toggle("tasks");
    if (key.ctrl && input === "o") return controller.toggle("threads");
    if (key.ctrl && input === "l") return controller.clear();
    if (key.return) {
      // Alt+Enter, or a line ending in a backslash, continues the prompt on a new line.
      if (key.meta) return setEditor(insert(text, "\n"));
      if (text.text[text.cursor - 1] === "\\") return setEditor(insert(backspace(text), "\n"));
      if (!text.text.trim()) return;
      setHistory(remember(historyRef.current, text.text));
      setEditor(emptyEditor);
      if (current.notice) controller.setNotice(undefined);
      void controller.submit(text.text);
      return;
    }
    if (key.tab) {
      const next = complete(text.text, hints);
      if (next) setEditor(editorOf(next));
      return;
    }
    if (key.upArrow) {
      const moved = up(text);
      if (moved) return setEditor(moved);
      const walked = historyUp(historyRef.current, text.text);
      if (walked) { setHistory(walked.history); setEditor(editorOf(walked.text)); }
      return;
    }
    if (key.downArrow) {
      const moved = down(text);
      if (moved) return setEditor(moved);
      const walked = historyDown(historyRef.current);
      if (walked) { setHistory(walked.history); setEditor(editorOf(walked.text)); }
      return;
    }
    const next = edit(text, input, key);
    if (next) setEditor(next);
  });

  const note = approval && approvalUi.id === approval.id ? approvalUi.note : undefined;
  const selectedIndex = approval && approvalUi.id === approval.id ? approvalUi.index : 0;
  const answerEditor = question && answer.id === question.id ? answer.editor : emptyEditor;

  // The root thread's entries not printed yet: the running reply and running tools.
  const root = view.rootThread ? view.threads[view.rootThread] : undefined;
  const live = (root?.transcript ?? []).filter((entry) => entry.seq > state.printed && isVisible(entry));
  const focused = state.focus ? view.threads[state.focus] : undefined;
  const dialog = Boolean(state.confirm || approval || question);
  const inner = width - 1;
  const waiting = view.approvals.length + view.questions.length;

  return (
    <ThemeContext.Provider value={theme}>
      <Static key={state.epoch} items={state.committed}>
        {(item) => <Box key={item.key} width={inner}><ItemView item={item} width={inner} /></Box>}
      </Static>
      <Box flexDirection="column" width={inner}>
        {live.map((entry) => <EntryView key={entry.seq} entry={entry} width={inner} live />)}
        <ChildThreads view={view} width={inner} />
        {focused ? <FocusPanel thread={focused} view={view} width={inner} /> : null}
        {state.panels.tasks ? <TasksPanel view={view} width={inner} /> : null}
        {state.panels.threads ? <ThreadsPanel view={view} width={inner} /> : null}
        {state.confirm ? <RewindDialog confirm={state.confirm} width={inner} /> : null}
        {approval ? (
          <ApprovalDialog approval={approval} index={0} total={view.approvals.length} view={view} selected={selectedIndex} note={note} width={inner} />
        ) : null}
        {question ? <QuestionDialog question={question} index={0} total={view.questions.length} view={view} editor={answerEditor} width={inner} /> : null}
        {waiting > 1 ? (
          <Text dimColor wrap="truncate-end">{`${waiting - 1} more waiting: ${[
            ...view.approvals.slice(1).map((item) => `${item.tool} (${item.thread})`),
            ...view.questions.slice(approval ? 0 : 1).map((item) => `question (${item.thread})`),
          ].join(", ")}`}</Text>
        ) : null}
        <QueueView queue={state.queue} width={inner} />
        <Box marginTop={1} flexDirection="column">
          <EditorView editor={editor} prompt="› " width={inner} dim={dialog}
            placeholder={dialog ? "answer the request above first" : state.running ? "type to queue a prompt · Esc interrupts" : width < 60 ? "/help for keys" : "Enter sends · Alt+Enter new line · /help for keys and commands"} />
          {!dialog ? <Completions text={editor.text} hints={hints} width={inner} /> : null}
        </Box>
        {state.notice ? <Text dimColor wrap="truncate-end">{state.notice}</Text> : null}
        <StatusBar state={state} modelLabel={modelLabel} width={inner} />
      </Box>
    </ThemeContext.Provider>
  );
}
