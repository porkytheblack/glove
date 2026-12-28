/**
 * News for a run of what went on without it: what people did on terminals, and
 * how calls ended that waited for somebody. The run finds out what there is to
 * tell before its turn hears of it: it makes the calls of buttons, and fetches
 * what a call returned. The turn goes on meanwhile, so one that takes long
 * holds nothing up.
 */
import type { FoundryCause } from "./chain.js";
import { isNewsDelivery, type FoundryConversationDelivery, type FoundryNewsDelivery } from "./delegation.js";

type Delivery = FoundryConversationDelivery;
type News = FoundryNewsDelivery & FoundryCause;
type Handler = (news: News) => void | Promise<void>;

export interface DeliveryInboxOptions {
  /** What the agent is to be told of it. Undefined when there is nothing to tell. */
  readonly tell: (news: News, signal: AbortSignal) => Promise<string | undefined>;
  readonly signal: AbortSignal;
  /** Let the turn read it. */
  readonly forward: (delivery: Delivery) => Promise<void>;
  /** Take back what the turn hasn't read yet. */
  readonly reclaim: (match: (delivery: Delivery) => boolean) => Promise<Delivery[]>;
  /** The run is about to act on it. */
  readonly joined: (delivery: Delivery) => void;
  readonly consumed: (deliveries: ReadonlyArray<Delivery>) => void;
  /** It couldn't be found out now, and has to come again. */
  readonly failed: (delivery: Delivery, cause: unknown) => void;
}

export class DeliveryInbox {
  private readonly ready = new WeakSet<Delivery>();
  /** The ones that got here. One that is handed over again for safety can cross with the run it was meant for. */
  private readonly taken = new Set<string>();
  private readonly handlers = new Map<News["kind"], Set<Handler>>();
  private readonly work = new Set<Promise<void>>();

  constructor(private readonly run: DeliveryInboxOptions) {}

  /** Whether a delivery has to go through here before the turn may read it. */
  takes(delivery: Delivery): boolean {
    return isNewsDelivery(delivery) && !this.ready.has(delivery);
  }

  /** The deliveries a run starts with, once it is known what to tell of them. Those that leave nothing to tell are gone. */
  async first(deliveries: ReadonlyArray<Delivery>): Promise<Delivery[]> {
    const ready = await Promise.all(deliveries.filter((delivery) => this.isNew(delivery)).map((delivery) => this.takes(delivery) ? this.prepare(delivery) : delivery));
    return ready.flatMap((delivery) => delivery ?? []);
  }

  /** One that arrived while the run is going. */
  take(delivery: Delivery): void {
    if (this.isNew(delivery)) this.track(this.handle(delivery));
  }

  /** Hear of one kind in `handler` instead of the turn, those included that the turn hasn't read yet. */
  on<Kind extends News["kind"]>(kind: Kind, handler: (news: Extract<News, { readonly kind: Kind }>) => void | Promise<void>): () => Promise<void> {
    const handlers = this.handlers.get(kind) ?? new Set<Handler>();
    this.handlers.set(kind, handlers.add(handler as Handler));
    const waiting = this.run.reclaim((delivery) => delivery.kind === kind).then(async (unread) => {
      for (const delivery of unread) await this.handle(delivery);
    });
    this.track(waiting);
    return async () => {
      handlers.delete(handler as Handler);
      await waiting;
    };
  }

  /** Resolves when nothing is being worked on. */
  async settle(): Promise<void> {
    while (this.work.size) await Promise.allSettled([...this.work]);
  }

  private isNew(delivery: Delivery): boolean {
    if (!isNewsDelivery(delivery)) return true;
    if (this.taken.has(delivery.deliveryId)) return false;
    this.taken.add(delivery.deliveryId);
    return true;
  }

  private track(work: Promise<unknown>): void {
    const tracked: Promise<void> = work.then(() => {}, () => {}).finally(() => { this.work.delete(tracked); });
    this.work.add(tracked);
  }

  private async handle(delivery: Delivery): Promise<void> {
    const ready = this.takes(delivery) ? await this.prepare(delivery) : delivery;
    if (ready) await this.pass(ready);
  }

  private async prepare(delivery: Delivery): Promise<Delivery | undefined> {
    if (!isNewsDelivery(delivery)) return delivery;
    try {
      const note = await this.run.tell(delivery, this.run.signal);
      if (note === undefined) {
        this.run.consumed([delivery]);
        return undefined;
      }
      const ready = { ...delivery, note };
      this.ready.add(ready);
      return ready;
    } catch (cause) {
      this.run.failed(delivery, cause);
      return undefined;
    }
  }

  private async pass(delivery: Delivery): Promise<void> {
    const handlers = isNewsDelivery(delivery) ? this.handlers.get(delivery.kind) : undefined;
    if (!handlers?.size) return this.run.forward(delivery);
    this.run.joined(delivery);
    try {
      for (const handler of [...handlers]) await handler(delivery as News);
      this.run.consumed([delivery]);
    } catch (cause) {
      this.run.failed(delivery, cause);
    }
  }
}
