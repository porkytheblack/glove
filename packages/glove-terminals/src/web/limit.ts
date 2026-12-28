// How many requests one link takes in a minute.

const WINDOW_MS = 60_000;
/** Links that are counted at the same time, so that they can't fill the memory. */
const MOST_LINKS = 20_000;

export class Limit {
  private readonly windows = new Map<string, { readonly until: number; taken: number }>();

  constructor(private readonly most: number) {}

  /** Count one more request. Returns how many seconds to wait when there have been too many, or 0. */
  take(link: string, now = Date.now()): number {
    const window = this.windows.get(link);
    if (!window || window.until <= now) {
      if (this.windows.size >= MOST_LINKS) this.tidy(now);
      this.windows.delete(link);
      this.windows.set(link, { until: now + WINDOW_MS, taken: 1 });
      return 0;
    }
    window.taken++;
    return window.taken > this.most ? Math.ceil((window.until - now) / 1_000) : 0;
  }

  /** Forget the links whose minute is over, or else the ones that were counted first. */
  private tidy(now: number): void {
    for (const [link, { until }] of this.windows) {
      if (until > now && this.windows.size < MOST_LINKS) return;
      this.windows.delete(link);
    }
  }
}
