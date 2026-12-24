/**
 * The hub: stamps events with `seq`, keeps a bounded history and hands each
 * event to listeners and streams.
 *
 * Publishing is synchronous and never waits for a consumer. Each stream has
 * its own bounded queue; when a consumer falls behind, the oldest queued
 * events are dropped and the consumer is given a `dropped` marker in their
 * place, so the agent never slows down for a reader.
 */
import { EVENT_VERSION, type LetherEvent, type LetherEventDraft, type LetherEventOf } from "./schema.js";

export type EventListener = (event: LetherEvent) => void | Promise<void>;

export interface HubOptions {
  /** Events kept for `history()`. Default 5000. */
  historySize?: number;
  /** Events a stream queues for a slow consumer before it drops the oldest. Default 1000. */
  streamBuffer?: number;
  /** Called when a listener throws or rejects. Default: ignored. */
  onListenerError?: (error: unknown, event: LetherEvent) => void;
}

export interface StreamOptions {
  /** Start with the events still in history. Default false: only events from now on. */
  replay?: boolean;
  /** Overrides the hub's `streamBuffer` for this stream. */
  buffer?: number;
}

type Dropped = LetherEventOf<"dropped">;

/** A bounded queue that replaces what it drops with one `dropped` marker. */
class DropQueue {
  private items: LetherEvent[] = [];
  private head = 0;
  private droppedFrom: number | undefined;
  private droppedTo = 0;
  private droppedCount = 0;

  constructor(private readonly capacity: number, private readonly session: () => string) {}

  get size(): number {
    return this.items.length - this.head + (this.droppedCount ? 1 : 0);
  }

  push(event: LetherEvent): void {
    this.items.push(event);
    while (this.items.length - this.head > this.capacity) {
      const old = this.items[this.head++]!;
      if (old.type === "dropped") {
        this.droppedFrom ??= old.from;
        this.droppedCount += old.count;
      } else {
        this.droppedFrom ??= old.seq;
        this.droppedCount++;
      }
      this.droppedTo = old.seq;
    }
    if (this.head > 1024 && this.head * 2 > this.items.length) {
      this.items = this.items.slice(this.head);
      this.head = 0;
    }
  }

  /** The next event: the drop marker first when events were dropped, then the oldest kept. */
  shift(): LetherEvent | undefined {
    if (this.droppedCount) {
      const marker: Dropped = {
        v: EVENT_VERSION, type: "dropped", seq: this.droppedTo, at: new Date().toISOString(), session: this.session(),
        from: this.droppedFrom ?? this.droppedTo, to: this.droppedTo, count: this.droppedCount,
      };
      this.droppedFrom = undefined;
      this.droppedCount = 0;
      return marker;
    }
    if (this.head >= this.items.length) return undefined;
    return this.items[this.head++];
  }

  /** Everything queued, marker first, without consuming. */
  peekAll(): LetherEvent[] {
    const out: LetherEvent[] = [];
    if (this.droppedCount) {
      out.push({
        v: EVENT_VERSION, type: "dropped", seq: this.droppedTo, at: new Date().toISOString(), session: this.session(),
        from: this.droppedFrom ?? this.droppedTo, to: this.droppedTo, count: this.droppedCount,
      });
    }
    return [...out, ...this.items.slice(this.head)];
  }
}

interface Consumer {
  queue: DropQueue;
  wake: (() => void) | undefined;
  done: boolean;
}

export class EventHub {
  private seq = 0;
  private readonly history: DropQueue;
  private readonly listeners = new Set<EventListener>();
  private readonly consumers = new Set<Consumer>();
  private closed = false;
  session = "";

  constructor(private readonly options: HubOptions = {}) {
    this.history = new DropQueue(options.historySize ?? 5000, () => this.session);
  }

  get lastSeq(): number {
    return this.seq;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /** Stamp and deliver an event. Returns it, or undefined once the hub is closed. */
  publish<D extends LetherEventDraft>(draft: D): LetherEvent | undefined {
    if (this.closed) return undefined;
    const event = { v: EVENT_VERSION, seq: ++this.seq, at: new Date().toISOString(), session: this.session, ...draft } as unknown as LetherEvent;
    this.history.push(event);
    for (const listener of [...this.listeners]) {
      try {
        const result = listener(event);
        if (result && typeof (result as Promise<void>).catch === "function") {
          (result as Promise<void>).catch((error) => this.listenerFailed(error, event));
        }
      } catch (error) {
        this.listenerFailed(error, event);
      }
    }
    for (const consumer of this.consumers) {
      consumer.queue.push(event);
      const wake = consumer.wake;
      consumer.wake = undefined;
      wake?.();
    }
    return event;
  }

  private listenerFailed(error: unknown, event: LetherEvent): void {
    try {
      this.options.onListenerError?.(error, event);
    } catch {
      // Reporting a listener's failure must not fail the run either.
    }
  }

  on(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** The kept events, oldest first, with a `dropped` marker first when older ones fell out. */
  historyEvents(): LetherEvent[] {
    return this.history.peekAll();
  }

  stream(options: StreamOptions = {}): AsyncIterable<LetherEvent> {
    const hub = this;
    return {
      [Symbol.asyncIterator](): AsyncIterator<LetherEvent> {
        const consumer: Consumer = { queue: new DropQueue(options.buffer ?? hub.options.streamBuffer ?? 1000, () => hub.session), wake: undefined, done: hub.closed };
        if (options.replay) for (const event of hub.history.peekAll()) consumer.queue.push(event);
        if (!hub.closed) hub.consumers.add(consumer);
        const finish = (): IteratorResult<LetherEvent> => {
          consumer.done = true;
          hub.consumers.delete(consumer);
          return { done: true, value: undefined };
        };
        return {
          async next(): Promise<IteratorResult<LetherEvent>> {
            for (;;) {
              const event = consumer.queue.shift();
              if (event) return { done: false, value: event };
              if (consumer.done || hub.closed) return finish();
              await new Promise<void>((resolve) => { consumer.wake = resolve; });
            }
          },
          async return(): Promise<IteratorResult<LetherEvent>> {
            return finish();
          },
        };
      },
    };
  }

  /** No more events. Streams end once they have handed out what they hold. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const consumer of this.consumers) {
      const wake = consumer.wake;
      consumer.wake = undefined;
      wake?.();
    }
    this.listeners.clear();
  }
}
