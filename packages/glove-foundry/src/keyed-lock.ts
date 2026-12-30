/**
 * One piece of work at a time for each key, in the order it was asked for.
 * Work for different keys goes on side by side. What concerns `all` of them
 * waits for everything asked for before it and holds up everything after it.
 */
export class KeyedLock {
  private readonly last = new Map<string, Promise<unknown>>();
  private barrier: Promise<unknown> = Promise.resolve();

  one<T>(key: string, work: () => Promise<T>): Promise<T> {
    const next = (this.last.get(key) ?? this.barrier).then(work);
    const over = next.catch(() => undefined);
    this.last.set(key, over);
    void over.then(() => { if (this.last.get(key) === over) this.last.delete(key); });
    return next;
  }

  all<T>(work: () => Promise<T>): Promise<T> {
    const next = Promise.all([this.barrier, ...this.last.values()]).then(work);
    this.barrier = next.catch(() => undefined);
    this.last.clear();
    return next;
  }
}
