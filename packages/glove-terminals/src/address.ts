// Addresses and icons that come with a document, which a stranger may have written.

const ONE_EMOJI = /^(?:\p{RI}\p{RI}|\p{Emoji}(?:\p{EMod}|\uFE0F\u20E3?)?(?:\u200D\p{Emoji}(?:\p{EMod}|\uFE0F)?)*)$/u;

export function isEmoji(text: string): boolean {
  return ONE_EMOJI.test(text) && !/^[\d#*]$/.test(text);
}

export function httpsAddress(text: string | undefined): URL | undefined {
  if (!text) return undefined;
  try {
    const url = new URL(text);
    return url.protocol === "https:" && !url.username && !url.password ? url : undefined;
  } catch {
    return undefined;
  }
}

/** An address as people read it: the site, and the page on it. */
export function shortAddress({ host, pathname }: URL): string {
  return host.replace(/^www\./, "") + (pathname === "/" ? "" : pathname);
}
