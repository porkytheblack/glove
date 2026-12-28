/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { TerminalObject } from "glove-terminals";
import { createTerminalView } from "../src/terminals/index";
import { Render } from "../src/render";

const terminal: TerminalObject = {
  version: 1, id: "trm_1", url: "https://go.example.com/t/1", status: "open", revision: 1, expires_at: "2026-12-29T09:00:00.000Z", access: "full",
  agent: { name: "Ada" }, answers: [], links: { acts: "https://go.example.com/t/1/acts" },
  document: {
    title: "Your order",
    tabs: [
      {
        id: "tea", label: "Tea", headline: { value: "€4", caption: "a cup" }, content: "**Fresh** <script>alert(1)</script>", icon: "leaf",
        facts: [{ name: "Shop", value: "https://shop.example/tea", kind: "link" }],
        inputs: [
          { id: "name", kind: "text", label: "Name", required: true, initial: "Jo" },
          { id: "size", kind: "choice", label: "Size", options: [{ id: "s", label: "Small" }, { id: "l", label: "Large" }], initial: "l" },
        ],
        buttons: [{ id: "buy", label: "Buy", style: "primary", does: "Pays €4 with your card." }],
      },
      { id: "coffee", label: "Coffee", summary: "None left", buttons: [{ id: "wait", label: "Wait" }] },
    ],
  },
};

test("an app's own parts are drawn, and plain ones stand in for the rest", () => {
  const Terminal = createTerminalView({
    Card: ({ terminal: { title }, children }) => <article className="mine"><h2>{title}</h2>{children}</article>,
    Button: ({ button }) => <button className={`btn-${button.style}`} onClick={button.press}>{button.label}</button>,
    Input: ({ input }) => <input className="own" type={input.type} value={input.value} onChange={(event) => { input.set(event.target.value); }} />,
    Icon: ({ name }) => <i className={name} />,
  });
  const html = renderToStaticMarkup(<Terminal terminal={terminal} />);
  assert.match(html, /^<article class="mine"><h2>Your order<\/h2>/);
  assert.match(html, /<button class="btn-primary">Buy<\/button><small data-terminal="hint" dir="auto">Pays €4 with your card\.<\/small>/);
  assert.match(html, /<input class="own" type="text" value="Jo"\/>/);
  assert.match(html, /<i class="leaf"><\/i><span dir="auto">Tea<\/span>/);
  assert.match(html, /role="tab" aria-selected="false"/);
  assert.match(html, /<input type="radio"[^>]*checked=""[^>]*\/><span>Large<\/span>/);
  assert.match(html, /<a href="https:\/\/shop\.example\/tea"[^>]*>shop\.example\/tea<\/a>/);
  assert.match(html, /<strong>Fresh<\/strong> &lt;script&gt;/);
  assert.doesNotMatch(html, /None left|iframe/);
});

test("a draft is drawn with the same parts, and nothing on it can be used", () => {
  const Terminal = createTerminalView();
  const html = renderToStaticMarkup(<Terminal draft={terminal.document} />);
  assert.match(html, /data-state="draft"/);
  assert.match(html, /<button type="button" data-style="primary"[^>]*disabled=""/);
  assert.match(html, /<input disabled=""[^>]*type="text"[^>]*value="Jo"/);
  assert.match(renderToStaticMarkup(<Terminal />), /Loading/);
});

test("Render hands a terminal to the app where it stands in the conversation", () => {
  const Terminal = createTerminalView();
  const glove = { timeline: [{ kind: "terminal" as const, draft: terminal.document, id: "trm_1", url: terminal.url }], slots: [], streamingText: "", busy: false } as unknown as Parameters<typeof Render>[0]["glove"];
  const html = renderToStaticMarkup(<Render glove={glove} renderTerminal={({ entry }) => <Terminal url={entry.url} draft={entry.draft} />} />);
  assert.match(html, /data-state="draft"[\s\S]*Your order/);
});
