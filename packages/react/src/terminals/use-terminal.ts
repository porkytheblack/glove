"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { createTerminalClient, type TerminalClientOptions, type TerminalDocument, type TerminalView } from "glove-terminals/client";

export interface UseTerminalOptions extends Omit<TerminalClientOptions, "draft"> {
  /** What there is of it while the agent is still writing: the `draft` of a timeline entry. */
  draft?: unknown;
}

/** A terminal as the parts there are to draw, kept in step with its host as long as the component is there. */
export function useTerminal({ url, draft, terminal, fetch, words, follow }: UseTerminalOptions): TerminalView {
  const written = draft as TerminalDocument | undefined;
  // Another link is another terminal. Everything else is read once, when it begins.
  const client = useMemo(
    () => createTerminalClient({ url, draft: written, terminal, fetch, words, follow }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [url],
  );
  useEffect(() => { client.setDraft(written); }, [client, written]);
  return useSyncExternalStore(client.subscribe, client.getSnapshot, client.getSnapshot);
}
