// What led to a change, so that a change can't set itself off again.

/**
 * The chain with one more link at its end, or `undefined` when the link is in
 * it already. A playbook must not run twice in one chain, so a host asks this
 * before it runs one, and stops when there is no answer:
 *
 * ```ts
 * const chain = extendChain(event.chain, `playbook:${playbook.name}`);
 * if (chain) await caches.write(write, { cause: { kind: "playbook" }, chain });
 * ```
 */
export function extendChain(chain: ReadonlyArray<string>, link: string): ReadonlyArray<string> | undefined {
  return chain.includes(link) ? undefined : [...chain, link];
}
