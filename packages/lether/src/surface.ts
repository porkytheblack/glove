/**
 * One assembled Lether with its event stream and interaction broker: what
 * every surface (headless run, TUI, daemon, editor adapter) is built on.
 *
 * A surface reads `events` (or folds them with `reduce`) to show what is
 * happening, answers `interactions` to approve calls and answer questions,
 * and calls `lether.run` to give the agent a prompt. `close` cancels anything
 * still waiting on a person and disposes the session; call it exactly once.
 */
import { assemble, type Assembled, type AssembleOptions } from "./assemble/index.js";
import { createInteractions, eventsExtension, type EventsHandle, type EventsOptions, type Interactions, type InteractionsOptions } from "./events/index.js";
import type { Lether } from "./lether.js";

export interface SurfaceOptions extends Omit<AssembleOptions, "approve" | "ask"> {
  events?: EventsOptions;
  /** Passed to the broker: timeouts, a policy for when nobody is present, what to do with always-allow rules. */
  interactions?: Omit<InteractionsOptions, "events">;
}

export interface Surface {
  assembled: Assembled;
  lether: Lether;
  events: EventsHandle;
  interactions: Interactions;
  /** Cancel pending approvals and questions, then dispose the session. Safe to call twice. */
  close(reason?: string): Promise<void>;
}

export async function openSurface(options: SurfaceOptions): Promise<Surface> {
  const { events: eventOptions, interactions: interactionOptions, extensions, ...rest } = options;
  const events = eventsExtension(eventOptions ?? {});
  const interactions = createInteractions({ ...interactionOptions, events });
  const assembled = await assemble({
    ...rest,
    approve: interactions.approve,
    ask: interactions.ask,
    extensions: [events.extension, interactions.extension, ...(extensions ?? [])],
  });
  let closing: Promise<void> | undefined;
  return {
    assembled,
    lether: assembled.lether,
    events,
    interactions,
    close: (reason = "the session is closing") => closing ??= (async () => {
      // close, not cancelAll: a child that asks during dispose's grace is answered at once too.
      interactions.close(reason);
      await assembled.dispose();
    })(),
  };
}
