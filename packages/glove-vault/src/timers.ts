/** Let a program end that has nothing else to do. Browsers have no such thing. */
export function unref(timer: unknown): void {
  (timer as { unref?: () => void }).unref?.();
}
