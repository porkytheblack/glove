// The web page of a terminal: drawn whole by the host, so it is there before
// any script runs, and with everything it needs in it.

import type { TerminalObject } from "./terminal";
import { drawTerminal } from "./web/card";
import { CLIENT } from "./web/client.generated";
import { attributes, Html, html } from "./web/html";
import { STYLE } from "./web/style";
import { WORDS, type TerminalPageWords } from "./web/words";

export type { TerminalPageWords } from "./web/words";

/** What a chat app shows of a link. Anybody may see it, and chat apps keep it. */
export interface TerminalPreview {
  readonly title: string;
  readonly description?: string;
  readonly url: string;
  /** The `https` address of a picture. */
  readonly image?: string;
}

export interface TerminalPageView {
  /** The terminal as a card, for whoever asks. Left out when there is none for them. */
  readonly terminal?: TerminalObject;
  readonly preview?: TerminalPreview;
  /** Styles and scripts of the page run only with this in their `nonce`. */
  readonly nonce: string;
}

/** Draws the page, as HTML. */
export type TerminalPage = (view: TerminalPageView) => string | Promise<string>;

export interface TerminalPageOptions {
  /** CSS that comes after the page's own. Most of the look is in the variables `--terminal-…`. */
  readonly css?: string;
  /** Other words for what the page itself says, for example in another language. */
  readonly words?: Partial<TerminalPageWords>;
  /** SVG for an icon by its name. The application's own, because it goes into the page as it is. */
  readonly icon?: (name: string) => string | undefined;
}

const RIGHT_TO_LEFT = /^(ar|ckb|dv|fa|he|ps|sd|ug|ur|yi)\b/i;

/** The words the page's script needs. */
const SPOKEN = [
  "sending", "changed", "unchanged", "invalid", "sign_in_first", "sign_in", "offline", "busy", "uploading", "remove", "shared", "no_location",
] as const satisfies ReadonlyArray<keyof TerminalPageWords>;

export function createTerminalPage({ css = "", words: own, icon }: TerminalPageOptions = {}): TerminalPage {
  const words = { ...WORDS, ...own };
  const style = new Html(`${STYLE}${css}`.replace(/<\/(?=style)/gi, "<\\/"));
  const spoken = JSON.stringify(Object.fromEntries(SPOKEN.map((name) => [name, words[name]])));

  return ({ terminal, preview, nonce }) => {
    const lang = terminal?.document.lang ?? "en";
    return html`<!doctype html>
<html${attributes({ lang, dir: RIGHT_TO_LEFT.test(lang) ? "rtl" : undefined })}>
<head>
<meta charset="utf-8">
<title>${terminal?.document.title ?? words.nothing}</title>
${preview && tags(preview)}<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<style${attributes({ nonce })}>${style}</style>
${terminal && html`<noscript><style${attributes({ nonce })}>.options, .give, .list .buttons { display: none; } .ticket[hidden] { display: flex !important; }</style></noscript>`}
</head>
<body>
<main id="terminal"${terminal && state(terminal, spoken)}>${terminal
  ? drawTerminal(terminal, { words, ...(icon ? { icon } : {}) })
  : html`<h1>${words.nothing}</h1><p class="prompt">${words.nothing_more}</p>`}</main>
${terminal && html`<script type="module"${attributes({ nonce })}>${new Html(CLIENT)}</script>`}
</body>
</html>`.text;
  };
}

function state({ revision, links, document }: TerminalObject, words: string): Html {
  return attributes({ "data-revision": revision, "data-mode": document.mode, "data-acts": links.acts, "data-stream": links.stream, "data-files": links.files, "data-words": words });
}

function tags({ title, description, url, image }: TerminalPreview): Html {
  const properties = { "og:title": title, "og:description": description, "og:type": "website", "og:url": url, "og:image": image, "terminal:version": "1" };
  return html`${Object.entries(properties).map(([property, content]) => content === undefined ? undefined : html`<meta${attributes({ property, content })}>\n`)}<link rel="alternate" type="application/vnd.glove.terminal+json"${attributes({ href: url })}>\n`;
}
