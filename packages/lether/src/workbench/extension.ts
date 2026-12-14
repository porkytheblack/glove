/**
 * The workbench as a Lether extension: changes made outside Lether reach
 * running threads as events, every thread sees its background commands in
 * the context block, and everything started is stopped on dispose.
 */
import { escapeXml, type IGloveRunnable } from "glove-core";
import type { LetherExtension } from "../extension.js";
import type { Session } from "../session.js";
import type { HostWorkbench } from "../workbench.js";
import type { ExternalChange } from "./watcher.js";

export interface WorkbenchExtensionOptions {
  /** Watch the checkout for changes made outside Lether. Default true. */
  watch?: boolean;
  /** Quiet time before a batch of changes is reported. Default 300 ms. */
  debounceMs?: number;
}

export function describeChange(change: ExternalChange): string {
  if (change.kind === "branch") {
    const now = change.branch ? `branch ${change.branch}` : "a detached HEAD";
    return `The checkout was switched${change.previous ? ` from branch ${change.previous}` : ""} to ${now} outside Lether. Files may differ from what you read; read them again before editing, and run checks again before relying on earlier results.`;
  }
  const more = change.more ? ` and ${change.more} more` : "";
  return `Files changed outside Lether: ${change.paths.join(", ")}${more}. Read a file again before editing it; earlier check results may no longer hold.`;
}

export function workbenchExtension(options: WorkbenchExtensionOptions = {}): LetherExtension {
  const agents = new Map<string, Pick<IGloveRunnable, "emitEvent">>();
  const benches = new Set<HostWorkbench>();
  let unsubscribe: (() => void) | undefined;
  let counter = 0;

  const deliver = (session: Session, change: ExternalChange) => {
    // The cached tree oid no longer describes the files.
    session.touched();
    const content = describeChange(change);
    const id = `external_${Date.now().toString(36)}_${++counter}`;
    for (const [threadId, agent] of agents) {
      const thread = session.threads.get(threadId);
      if (!thread || (thread.depth > 0 && thread.status !== "running")) continue;
      agent.emitEvent({ id: `${id}_${threadId}`, source: "lether:workbench", kind: `external-${change.kind}`, content, whenIdle: "defer" })
        .catch(() => { /* the agent is not built yet or has gone; nothing to tell */ });
    }
  };

  return {
    name: "workbench",
    setup(session) {
      benches.add(session.workbench);
      if (options.watch !== false) {
        unsubscribe = session.workbench.onExternalChange((change) => deliver(session, change), {
          ...(options.debounceMs !== undefined ? { debounceMs: options.debounceMs } : {}),
        });
      }
    },
    mount(builder, thread, session) {
      // Glove's builder is the agent it builds; events can be sent once it is built.
      agents.set(thread.id, builder as unknown as IGloveRunnable);
      benches.add(session.workbenchFor(thread));
    },
    context(session, thread) {
      const running = session.workbenchFor(thread).backgroundJobs().filter((job) => job.status === "running");
      if (!running.length) return undefined;
      const lines = running.map((job) => {
        const seconds = Math.round((Date.now() - job.startedAt) / 1000);
        const command = job.command.length > 80 ? `${job.command.slice(0, 77)}…` : job.command;
        return `${job.handle} ${job.service ? `service ${escapeXml(job.service)} ` : ""}running ${seconds} s: ${escapeXml(command)}`;
      });
      return `<background>\n${lines.join("\n")}\n</background>`;
    },
    async dispose() {
      unsubscribe?.();
      await Promise.all([...benches].map((bench) => bench.dispose()));
      benches.clear();
      agents.clear();
    },
  };
}
