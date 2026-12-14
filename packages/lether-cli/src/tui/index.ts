/**
 * `runTui`: the interactive terminal interface over an open surface. It
 * renders until the user quits and resolves the exit code. It never closes
 * the surface (the caller does), but it stops its own subscriptions, aborts
 * a turn still running, and gives the terminal back (raw mode off, cursor
 * shown) on every way out.
 */
import { render } from "ink";
import { createElement } from "react";
import type { RunTui, TuiOptions } from "../contract.js";
import { App } from "./App.js";
import type { TuiController } from "./controller.js";
import { colorFromEnv } from "./theme.js";

export { App, type AppProps } from "./App.js";
export { TuiController, type TuiState, type ControllerOptions } from "./controller.js";
export { colorFromEnv } from "./theme.js";

type TtyIn = NodeJS.ReadStream & { setRawMode?: (mode: boolean) => unknown };

export const runTui: RunTui = async (options: TuiOptions) => {
  const stdin = options.stdin as TtyIn;
  const stdout = options.stdout as NodeJS.WriteStream;
  if (!stdin.isTTY || typeof stdin.setRawMode !== "function") {
    stdout.write("lether: the terminal interface needs an interactive terminal (stdin is not a TTY). Use -p \"<prompt>\" for a headless run.\n");
    return 2;
  }
  if (options.signal?.aborted) return 130;
  let code = 0;
  let controller: TuiController | undefined;
  const clearScreen = (): void => {
    // Erase the screen and the scrollback, then home the cursor.
    if (stdout.isTTY) stdout.write("\u001B[2J\u001B[3J\u001B[H");
  };
  const instance = render(
    createElement(App, {
      surface: options.surface,
      modelLabel: options.modelLabel,
      ...(options.initialPrompt !== undefined ? { initialPrompt: options.initialPrompt } : {}),
      onExit: (exitCode: number) => { code = exitCode; },
      onController: (made: TuiController) => { controller = made; },
      color: colorFromEnv(),
      clearScreen,
    }),
    { stdin, stdout, exitOnCtrlC: false, patchConsole: false },
  );
  const onAbort = (): void => {
    code = 130;
    controller?.stop();
    try { instance.unmount(); } catch { /* already unmounted */ }
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    await instance.waitUntilExit();
  } catch (cause) {
    code = 1;
    try { stdout.write(`lether: the terminal interface failed: ${cause instanceof Error ? cause.message : String(cause)}\n`); } catch { /* the terminal is gone */ }
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
    controller?.stop();
    try { instance.unmount(); } catch { /* already unmounted */ }
    instance.cleanup();
    // Let an aborted turn wind down so the caller's close() does not race it.
    await controller?.settled(5000);
  }
  return code;
};
