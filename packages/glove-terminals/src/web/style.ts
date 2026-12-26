// How the page looks. An application changes it with CSS of its own, most of
// it through the variables at the top.

export const STYLE = `
:root {
  color-scheme: light dark;
  --terminal-ground: #e6ebf3;
  --terminal-paper: #ffffff;
  --terminal-ink: #0a1428;
  --terminal-soft: #4c5a75;
  --terminal-line: #cdd6e4;
  --terminal-accent: #0a1428;
  --terminal-on-accent: #ffffff;
  --terminal-mark: #f7b415;
  --terminal-positive: #14693f;
  --terminal-negative: #b0271d;
  --terminal-warning: #865300;
  --terminal-info: #0047dd;
  --terminal-radius: 14px;
  --terminal-font: "Avenir Next", "Segoe UI Variable Text", Seravek, "Noto Sans", system-ui, sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root {
    --terminal-ground: #0a1428;
    --terminal-paper: #15223d;
    --terminal-ink: #f1f4fa;
    --terminal-soft: #a7b4cc;
    --terminal-line: #33446a;
    --terminal-accent: #f7b415;
    --terminal-on-accent: #0a1428;
    --terminal-positive: #7fd3a4;
    --terminal-negative: #ff9d92;
    --terminal-warning: #ffc861;
    --terminal-info: #9dbdff;
  }
}
*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }
html { background: var(--terminal-ground); -webkit-text-size-adjust: 100%; }
body {
  margin: 0; color: var(--terminal-ink); background: var(--terminal-ground);
  font: 400 1.0625rem/1.5 var(--terminal-font); overflow-wrap: anywhere;
}
main { max-width: 36rem; margin: 0 auto; padding: max(1.25rem, env(safe-area-inset-top)) 1rem max(2.5rem, env(safe-area-inset-bottom)); }
main:has([data-layout="compare"], [data-layout="carousel"]) { max-width: 68rem; }
h1, h2, h3, h4, h5, h6, p, dl, dd, ul, ol, figure { margin: 0; }
button, input, select, textarea { font: inherit; color: inherit; }
a { color: var(--terminal-info); text-underline-offset: .18em; }
:focus-visible { outline: 3px solid var(--terminal-mark); outline-offset: 2px; }
.icon { display: inline-flex; margin-inline-end: .4em; vertical-align: -.1em; }
.icon svg { width: 1.1em; height: 1.1em; }

/* Who asks. It stands outside the tickets, where nothing the agent writes can reach. */
.asks { display: flex; align-items: center; gap: .625rem; color: var(--terminal-soft); font-size: .9375rem; }
.face {
  flex: none; display: grid; place-items: center; width: 2rem; height: 2rem; border-radius: 50%;
  background: var(--terminal-mark); color: #0a1428; font-weight: 700; font-size: .9375rem;
}
h1 { margin-top: 1.125rem; font-size: clamp(1.625rem, 1.35rem + 1.6vw, 2.125rem); line-height: 1.15; font-weight: 700; letter-spacing: -.015em; text-wrap: balance; }
.prompt { margin-top: .5rem; color: var(--terminal-soft); font-size: 1.125rem; text-wrap: pretty; }
.notice { margin-top: 1.25rem; padding: .75rem 1rem; border-radius: var(--terminal-radius); border: 1.5px dashed var(--terminal-line); color: var(--terminal-soft); }
.until { margin-top: 1rem; color: var(--terminal-soft); font-size: .875rem; text-align: center; }

/* The options, as tabs that stand on their ticket. */
.options { display: flex; gap: 4px; margin-top: 1.5rem; overflow-x: auto; scrollbar-width: none; scroll-snap-type: x proximity; }
.option {
  flex: 1 0 min(9.5rem, 44%); display: flex; flex-direction: column; justify-content: flex-end; gap: .125rem;
  padding: .75rem 1rem .8125rem; border: 0; border-radius: var(--terminal-radius) var(--terminal-radius) 0 0; scroll-snap-align: start;
  background: color-mix(in srgb, var(--terminal-paper) 45%, var(--terminal-ground)); color: var(--terminal-soft);
  text-align: start; cursor: pointer; box-shadow: inset 0 4px 0 transparent; transition: box-shadow .15s, background-color .15s;
}
.option:hover { background: color-mix(in srgb, var(--terminal-paper) 70%, var(--terminal-ground)); }
.option:focus-visible { outline-offset: -4px; }
.option > * { text-align: match-parent; }
.option .label { font-size: .9375rem; line-height: 1.3; }
.option .value { font-size: 1.1875rem; font-weight: 700; line-height: 1.25; font-variant-numeric: tabular-nums; }
.option[aria-selected="true"] { background: var(--terminal-paper); color: var(--terminal-ink); box-shadow: inset 0 4px 0 var(--terminal-mark); }
.options + .tickets { margin-top: 0; }
.options + .tickets .ticket { border-start-start-radius: 0; border-start-end-radius: 0; }

/* A ticket: what the agent says, a line to tear along, and what the person gives. */
.tickets, main > .ticket { margin-top: 1.5rem; }
.tickets { display: grid; gap: 1rem; }
.ticket { min-width: 0; background: var(--terminal-paper); border-radius: var(--terminal-radius); display: flex; flex-direction: column; }
.tickets[data-layout="compare"] { grid-template-columns: repeat(auto-fit, minmax(min(15.5rem, 100%), 1fr)); }
.tickets[data-layout="carousel"] { display: flex; overflow-x: auto; scroll-snap-type: x mandatory; margin-inline: -1rem; padding: 0 1rem .5rem; scroll-padding-inline: 1rem; }
.tickets[data-layout="carousel"] .ticket { flex: 0 0 min(21rem, 86%); scroll-snap-align: start; }
.told { display: grid; gap: .875rem; align-content: start; padding: 1.25rem; flex: 1; }
.told > * { min-width: 0; }
h2 { font-size: 1.1875rem; line-height: 1.3; font-weight: 700; }
.headline .value { font-size: 1.875rem; line-height: 1.15; font-weight: 700; letter-spacing: -.01em; font-variant-numeric: tabular-nums; }
h2 + .headline { margin-top: -.5rem; }
.caption, .detail, .hint, .does, .optional, .source, .who { color: var(--terminal-soft); }
.give, .receipt { position: relative; display: grid; gap: 1.125rem; padding: 1.375rem 1.25rem 1.25rem; }
.told + .give, .told + .receipt { border-top: 2px dashed var(--terminal-line); }
.told + .give::before, .told + .give::after, .told + .receipt::before, .told + .receipt::after {
  content: ""; position: absolute; top: -10px; width: 18px; height: 18px; border-radius: 50%; background: var(--terminal-ground);
}
.told + :is(.give, .receipt)::before { inset-inline-start: -9px; }
.told + :is(.give, .receipt)::after { inset-inline-end: -9px; }

/* What it says */
.facts { display: grid; gap: .5rem; }
.facts > div { display: flex; justify-content: space-between; gap: 1rem; }
.facts dt { flex: 0 1 auto; color: var(--terminal-soft); }
.facts dd { flex: 0 1 auto; text-align: end; font-weight: 600; font-variant-numeric: tabular-nums; }
.facts div:not(:has(dt)) dd { text-align: start; font-weight: 400; }
.images { display: flex; gap: .5rem; margin: -1.25rem -1.25rem 0; overflow: hidden; border-radius: var(--terminal-radius) var(--terminal-radius) 0 0; }
.options + .tickets .images { border-radius: 0; }
.images[data-many] { overflow-x: auto; scroll-snap-type: x mandatory; }
.images img { display: block; width: 100%; aspect-ratio: 16 / 10; object-fit: cover; background: var(--terminal-line); }
.images[data-many] img { flex: 0 0 88%; scroll-snap-align: start; }
.content { display: grid; gap: .75rem; }
.content > * { min-width: 0; }
.content :is(ul, ol) { padding-inline-start: 1.35rem; }
.content li + li { margin-top: .25rem; }
.content :is(h3, h4, h5, h6) { font-size: 1.0625rem; font-weight: 700; }
.content blockquote { margin: 0; padding-inline-start: .875rem; border-inline-start: 3px solid var(--terminal-line); color: var(--terminal-soft); }
.content code { font: .9em/1.5 ui-monospace, "SF Mono", Menlo, Consolas, monospace; background: var(--terminal-ground); border-radius: 5px; padding: .1em .3em; }
.content pre { overflow-x: auto; background: var(--terminal-ground); border-radius: 8px; padding: .75rem .875rem; }
.content pre code { padding: 0; background: none; overflow-wrap: normal; }
.content hr { width: 100%; border: 0; border-top: 1.5px solid var(--terminal-line); }
.table { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; }
th, td { padding: .4rem .75rem .4rem 0; text-align: start; vertical-align: top; border-bottom: 1px solid var(--terminal-line); }
th { color: var(--terminal-soft); font-weight: 600; }
.end { text-align: end; } .center { text-align: center; }
.site { font-size: .875em; color: var(--terminal-soft); }
.site::before { content: "("; } .site::after { content: ")"; }
.files { list-style: none; padding: 0; display: grid; gap: .5rem; }
.files a { display: block; padding: .625rem .875rem; border: 1.5px solid var(--terminal-line); border-radius: 10px; font-weight: 600; text-decoration: none; }
.source { font-size: .875rem; }

/* A list */
.section { font-size: .9375rem; font-weight: 700; color: var(--terminal-soft); }
.section + .list { margin-top: -.625rem; }
.list { list-style: none; padding: 0; }
.list > li { border-top: 1px solid var(--terminal-line); padding: .25rem 0; }
.list > li:first-child { border-top: 0; }
.row { display: flex; align-items: center; gap: .75rem; width: 100%; padding: .5rem 0; border: 0; background: none; text-align: start; }
.row > .icon { margin: 0; font-size: 1.5rem; }
button.row { cursor: pointer; border-radius: 8px; }
button.row::after { content: ""; flex: none; width: .5em; height: .5em; margin-inline-end: 3px; border: solid var(--terminal-soft); border-width: 2px 2px 0 0; rotate: 45deg; }
[dir="rtl"] button.row::after { rotate: -135deg; }
button.row:hover .title { text-decoration: underline; text-underline-offset: .2em; }
button.row[aria-pressed="true"] { position: relative; }
button.row[aria-pressed="true"]::before { content: ""; position: absolute; inset-block: .25rem; inset-inline-start: -1.25rem; width: 5px; border-start-end-radius: 5px; border-end-end-radius: 5px; background: var(--terminal-mark); }
.thumb { flex: none; width: 3.25rem; height: 3.25rem; border-radius: 9px; object-fit: cover; background: var(--terminal-line); }
.words { display: grid; flex: 1; min-width: 0; }
.title { font-weight: 600; }
.detail { font-size: .9375rem; line-height: 1.4; }
.side { display: grid; justify-items: end; gap: .125rem; }
.side .value { font-weight: 700; font-variant-numeric: tabular-nums; }
.badge { font-size: .8125rem; line-height: 1.3; padding: .125rem .5rem; border-radius: 99px; background: var(--terminal-ground); }
.list .facts { padding-bottom: .5rem; font-size: .9375rem; }

/* What the person gives */
.field { display: grid; gap: .375rem; min-width: 0; }
.field .label { font-weight: 600; }
.optional, .hint, .does, .problem { font-size: .875rem; font-weight: 400; line-height: 1.4; }
.field :is(input:not([type="checkbox"], [type="radio"], [type="file"]), textarea, select) {
  width: 100%; min-height: 3rem; padding: .625rem .875rem; border: 1.5px solid color-mix(in srgb, var(--terminal-soft) 60%, var(--terminal-line)); border-radius: 10px;
  background: var(--terminal-paper);
}
.field textarea { resize: vertical; }
.field :is(input, textarea)::placeholder { color: var(--terminal-soft); opacity: .8; }
.problem { color: var(--terminal-negative); font-weight: 600; }
.problem:empty, .says:empty, .added:empty { display: none; }
.field[data-wrong] :is(input, textarea, select) { border-color: var(--terminal-negative); }
.choices { display: grid; gap: .5rem; }
.choice { display: flex; align-items: flex-start; gap: .75rem; padding: .6875rem .875rem; border: 1.5px solid var(--terminal-line); border-radius: 10px; cursor: pointer; }
.choice:has(:checked) { border-color: var(--terminal-ink); box-shadow: inset 0 0 0 1px var(--terminal-ink); }
.choice:has(:focus-visible) { outline: 3px solid var(--terminal-mark); outline-offset: 2px; }
.choice input { flex: none; width: 1.25rem; height: 1.25rem; margin: .15rem 0 0; accent-color: var(--terminal-accent); outline: none; }
.added { list-style: none; padding: 0; display: grid; gap: .375rem; }
.added li { display: flex; justify-content: space-between; align-items: center; gap: .75rem; }
.added button { min-width: 2.75rem; min-height: 2.75rem; border: 0; border-radius: 8px; background: none; cursor: pointer; }
label.button { position: relative; }
label.button input { position: absolute; inset: 0; opacity: 0; width: 100%; cursor: pointer; }
label.button:has(:focus-visible) { outline: 3px solid var(--terminal-mark); outline-offset: 2px; }

.buttons { display: grid; gap: .75rem; }
.press { display: grid; gap: .375rem; }
.button {
  display: flex; justify-content: center; align-items: center; width: 100%; min-height: 3.125rem; padding: .6875rem 1.25rem; border-radius: 12px;
  border: 1.5px solid color-mix(in srgb, var(--terminal-ink) 55%, var(--terminal-line)); background: transparent; color: var(--terminal-ink);
  font-weight: 650; text-align: center; text-decoration: none; cursor: pointer; transition: background-color .15s, transform .1s;
}
.button:hover { background: color-mix(in srgb, var(--terminal-ink) 7%, transparent); }
.button:active { transform: scale(.985); }
.button.primary { background: var(--terminal-accent); border-color: var(--terminal-accent); color: var(--terminal-on-accent); }
.button.primary:hover { background: color-mix(in srgb, var(--terminal-accent) 86%, var(--terminal-paper)); }
.button.danger { background: var(--terminal-negative); border-color: var(--terminal-negative); color: var(--terminal-paper); }
.button.danger:hover { background: color-mix(in srgb, var(--terminal-negative) 86%, var(--terminal-paper)); }
.button.quiet { border-color: transparent; color: var(--terminal-soft); }
.button:disabled { opacity: .5; cursor: default; transform: none; }
.does { text-align: center; text-wrap: pretty; }
.sure { display: grid; gap: .625rem; }
.sure > p { font-weight: 600; text-align: center; }
.press:has(.sure:not([hidden])) > .button { display: none; }
.buttons[data-small] { display: flex; flex-wrap: wrap; gap: .5rem; padding: 0 0 .5rem; }
.buttons[data-small] .button { width: auto; min-height: 2.75rem; padding: .375rem .9375rem; border-radius: 10px; }
.buttons[data-small] :is(.does, .sure > p) { text-align: start; }
.says { color: var(--terminal-soft); text-align: center; }
.says[data-wrong] { color: var(--terminal-negative); font-weight: 600; }
main[data-sending] :is(.button, .row, .option) { pointer-events: none; }
main[data-sending] .give .button.pressed, main[data-sending] .list .button.pressed { opacity: .65; }

/* The stub that comes off once it is answered */
.receipt { gap: .375rem; }
.receipt:focus { outline: none; }
.stamp { font-size: 1.1875rem; font-weight: 700; display: flex; align-items: baseline; gap: .5rem; }
.stamp::before { content: ""; flex: none; width: .7em; height: .7em; border-radius: 50%; background: var(--terminal-mark); }
.receipt .facts { margin-top: .5rem; }
.went { margin-top: .375rem; }
.went[data-state="done"] { color: var(--terminal-positive); }
.went:is([data-state="failed"], [data-state="unknown"]) { color: var(--terminal-negative); }
@media (prefers-reduced-motion: no-preference) {
  .ticket[data-fresh] .receipt { animation: tear .5s cubic-bezier(.2, .9, .3, 1.2) both; }
  .ticket[data-fresh] .stamp::before { animation: stamp .35s .2s cubic-bezier(.2, .9, .3, 1.4) both; }
  @keyframes tear { from { transform: none; } 45% { transform: translateY(10px) rotate(-.8deg); } to { transform: none; } }
  @keyframes stamp { from { transform: scale(0); } }
}
@media (prefers-reduced-motion: reduce) { * { transition: none !important; } }

[data-tone="accent"] { --tone: var(--terminal-info); }
[data-tone="positive"] { --tone: var(--terminal-positive); }
[data-tone="negative"] { --tone: var(--terminal-negative); }
[data-tone="warning"] { --tone: var(--terminal-warning); }
[data-tone="info"] { --tone: var(--terminal-info); }
[data-tone="muted"] { --tone: var(--terminal-soft); }
[data-tone="own"] { --tone: var(--own); }
:is(.value, dd, .button)[data-tone] { color: var(--tone); }
.ticket[data-tone] h2, .option[data-tone] .label { color: var(--tone); }
`;
