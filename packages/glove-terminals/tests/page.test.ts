import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import { createTerminalPage, type TerminalPageOptions } from "../src/page";
import { presentTerminal } from "../src/present";
import type { StoredTerminal, TerminalReader } from "../src/terminal";
import { BUSES, owner, stored, yaml } from "./helpers";

const LINK = "https://ada.example/t/pV3x";
const HOW = { url: LINK, agent: { name: "Ada", works_for: "Jo" }, takesFiles: true, fileUrl: (file: string) => `${LINK}/files/${encodeURIComponent(file)}` };
const draw = (terminal: StoredTerminal, options: TerminalPageOptions = {}, reader: TerminalReader = owner) =>
  createTerminalPage(options)({
    terminal: presentTerminal(terminal, { ...reader, card: true }, HOW),
    preview: { title: terminal.document.title, url: LINK },
    nonce: "n0nce",
  }) as string;

/** Every tag of a page with its attributes. Fails where there is a `<` that begins none. */
function tagsOf(page: string): Array<{ name: string; attributes: Record<string, string> }> {
  const markup = page.replace(/^<!doctype html>/, "").replace(/(<(script|style)\b[^>]*>)[\s\S]*?(<\/\2>)/g, "$1$3");
  const tags: Array<{ name: string; attributes: Record<string, string> }> = [];
  const text = markup.replace(/<(\/?)([a-z][a-z0-9]*)((?:\s+[a-z][a-z:-]*(?:="[^"<>]*")?)*)\s*>/g, (_whole, end: string, name: string, attributes: string) => {
    if (!end) tags.push({ name, attributes: Object.fromEntries([...attributes.matchAll(/([a-z][a-z:-]*)(?:="([^"]*)")?/g)].map(([, one, value]) => [one, value ?? ""])) });
    return "";
  });
  assert.doesNotMatch(text, /[<>]/, "something in the page was read as a tag");
  return tags;
}

const visible = (page: string) => page.replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/g, "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

describe("The page", () => {
  it("runs what client.ts says", async () => {
    const { clientScript } = await import(new URL("../scripts/client.mjs", import.meta.url).href) as { clientScript(): Promise<string> };
    assert.equal(await readFile(new URL("../src/web/client.generated.ts", import.meta.url), "utf8"), await clientScript(), "run pnpm --filter glove-terminals client");
  });

  it("shows whose agent asks, the options, their prices and what a button will do", () => {
    const text = visible(draw(stored(BUSES)));
    assert.match(text, /Ada, Jo&#39;s agent, asks Which bus\? Both arrive before noon\./);
    for (const one of ["6:30 departure", "8:00 departure", "Pick this one"]) assert.ok(text.includes(one), one);
    assert.doesNotMatch(text, /\{\{|undefined|\[object/);
  });

  it("can't be broken out of, whatever an agent, a person or a tool writes", () => {
    const evil = `"><img src=x onerror=alert(1)><script>alert(1)</script></style></title><!-- ' onmouseover='x`;
    const says = JSON.stringify(evil);
    const terminal = stored(yaml`
      title: ${says}
      prompt: ${says}
      lang: en
      mode: multi
      tabs:
        - id: a
          label: ${says}
          tone: "#ff0000"
          headline: {value: ${says}, caption: ${says}, tone: warning}
          summary: ${says}
          content: ${JSON.stringify(`# ${evil}\n\n${evil}\n\n[${evil}](https://evil.example/"><script>alert(1)</script>)\n\n<script>alert(1)</script>\n\n\`\`\`\n${evil}\n\`\`\``)}
          facts:
            - {name: ${says}, value: ${says}}
            - {name: Site, value: "javascript:alert(1)", kind: link}
            - {name: Other, value: "https://ok.example/a?b=\\"><script>", kind: link}
          images: [{url: "https://pictures.example.com/a.png?x=\\"><script>", alt: ${says}}]
          files: [{file: f1, name: ${says}}]
          source: {url: "https://ok.example/", name: ${says}, read_at: "2026-12-26T08:00:00Z"}
          list:
            items: [{title: ${says}, detail: ${says}, value: ${says}, badge: ${says}, section: ${says}, facts: [{name: ${says}, value: ${says}}]}]
          inputs:
            - {id: words, kind: text, label: ${says}, placeholder: ${says}, initial: ${says}}
            - {id: long, kind: text, multiline: true, label: B, initial: ${JSON.stringify(`</textarea>${evil}`)}}
            - {id: menu, kind: choice, display: menu, label: C, options: [{id: ${says}, label: ${says}, detail: ${says}}]}
            - {id: list, kind: choice, label: D, options: [{id: ${says}, label: ${says}, detail: ${says}}]}
          buttons: [{id: go, label: ${says}, does: ${says}, confirm: ${says}, unavailable: ${says}}]
        - {id: b, label: B, inputs: [{id: note, kind: text, label: ${says}}], buttons: [{id: go, label: ${says}}]}
    `, {
      answers: [{ tab: "b", button: "go", label: evil, value: evil, inputs: { note: evil }, by: { name: evil, outside: true }, via: "tap", at: "2026-12-26T09:00:00Z", action: { state: "failed", note: evil } }],
    }, { allowsPicture: () => true, keepsFiles: true });
    const page = createTerminalPage()({
      terminal: presentTerminal(terminal, { ...owner, card: true, unavailable: { "a/go": evil } }, { ...HOW, agent: { name: evil, works_for: evil } }),
      preview: { title: evil, description: evil, url: LINK, image: `https://ok.example/"><script>` }, nonce: "n0nce",
    }) as string;
    const tags = tagsOf(page);
    const count = (name: string) => tags.filter((tag) => tag.name === name).length;
    assert.deepEqual([count("script"), count("img"), count("form"), count("iframe")], [1, 1, 0, 0]);
    assert.deepEqual(tags.filter(({ name }) => name === "a").map(({ attributes }) => attributes.href), [
      "https://ok.example/a?b=%22%3E%3Cscript%3E", "https://evil.example/%22%3E%3Cscript%3Ealert(1)%3C/script%3E", `${LINK}/files/f1`, "https://ok.example/",
    ]);
    for (const { name, attributes } of tags) {
      for (const [attribute, value] of Object.entries(attributes)) {
        assert.doesNotMatch(attribute, /^on/, `${name} ${attribute}`);
        if (["href", "src", "action", "formaction"].includes(attribute)) assert.match(value, /^(https:\/\/|\/)/, `${name} ${attribute}="${value}"`);
        if (attribute === "style") assert.match(value, /^--own: #[0-9a-f]{3,6}$/i);
      }
      if (name === "a" && attributes.target) assert.match(attributes.rel ?? "", /noopener/);
    }
    assert.ok(visible(page).includes("&lt;script&gt;alert(1)&lt;/script&gt;"), "it is shown as the text it is");
    assert.doesNotMatch(page, /href="javascript/);
  });

  it("shows inputs of every kind, each with its label, and never the value of a secret", () => {
    const page = draw(stored(yaml`
      title: Details
      tabs:
        - id: you
          label: You
          inputs:
            - {id: name, kind: text, label: Name, required: true, initial: Jo}
            - {id: seats, kind: number, label: Seats, initial: 2}
            - {id: mail, kind: email, label: Mail}
            - {id: phone, kind: phone, label: Phone}
            - {id: day, kind: date, label: Day}
            - {id: size, kind: choice, label: Size, options: [{id: s, label: Small}, {id: l, label: Large}], initial: l}
            - {id: extras, kind: choice, multiple: true, label: Extras, options: [{id: x, label: X}, {id: y, label: Y}]}
            - {id: town, kind: choice, display: menu, label: Town, options: [{id: n, label: Nakuru}]}
            - {id: scan, kind: file, label: Scan, accept: ["image/*"], multiple: true}
            - {id: where, kind: location, label: Where}
            - {id: pin, kind: secret, label: PIN}
          buttons: [{id: send, label: Send}]
    `, {}, { keepsFiles: true, keepsSecrets: true }));
    const tags = tagsOf(page);
    const labels = new Set(tags.filter(({ name }) => name === "label").map(({ attributes }) => attributes.for));
    const ids = tags.map(({ attributes }) => attributes.id).filter(Boolean);
    assert.equal(new Set(ids).size, ids.length, "an id stands twice in the page");
    for (const { name, attributes } of tags.filter((tag) => ["input", "textarea", "select"].includes(tag.name) && !["radio", "checkbox", "file"].includes(tag.attributes.type ?? ""))) assert.ok(labels.has(attributes.id!), `${name} ${attributes.id} has no label`);
    for (const { attributes } of tags) for (const name of ["aria-describedby", "aria-labelledby", "aria-controls"]) for (const id of attributes[name]?.split(" ") ?? []) assert.ok(ids.includes(id), `${name} leads to ${id}`);
    const input = (id: string) => tags.find(({ attributes }) => attributes.id === `input-you-${id}`)!;
    assert.deepEqual([input("name").attributes.value, input("seats").attributes.type, input("mail").attributes.type, input("phone").attributes.type, input("day").attributes.type], ["Jo", "number", "email", "tel", "date"]);
    assert.deepEqual([input("pin").attributes.type, input("pin").attributes.value, input("scan").attributes.accept], ["password", undefined, "image/*"]);
    assert.equal(tags.filter(({ attributes }) => attributes.type === "radio" && "checked" in attributes).length, 1);
    assert.match(visible(page), /PIN optional The agent never sees this\./);
  });

  it("puts the answer where the buttons were", () => {
    const answered = stored(BUSES, {
      status: "resolved", ended_at: "2026-12-26T09:00:00Z",
      answers: [{ tab: "late", button: "pick", label: "Pick this one", value: "late", inputs: { seats: 2 }, secrets: [{ input: "pin", reference: "vault://x/y" }], by: { name: "Jo", outside: false }, via: "tap", at: "2026-12-26T09:00:00Z", action: { state: "done", note: "Ticket 7741" } }],
    });
    const page = draw(answered);
    assert.doesNotMatch(page, /data-button|data-tap|vault:/);
    assert.match(visible(page), /Pick this one Jo, 2026-12-26 09:00 UTC/);
    assert.match(visible(page), /Done: Ticket 7741/);
    const tickets = tagsOf(page).filter(({ attributes }) => attributes.class === "ticket");
    assert.deepEqual(tickets.map(({ attributes }) => [attributes["data-tab"], "hidden" in attributes]), [["early", true], ["late", false]], "the option that was picked is the one that shows");
  });

  it("says how it ended when nobody answered, and when there is nothing", async () => {
    assert.match(visible(draw(stored(BUSES, { status: "cancelled" }))), /This was closed\. It needs no answer\./);
    assert.match(visible(draw(stored(BUSES, { status: "expired", expires_at: "2026-12-26T09:00:00Z" }))), /Nobody answered in time\. This closed on 2026-12-26 09:00 UTC \./);
    const nothing = await createTerminalPage()({ nonce: "x" });
    assert.match(visible(nothing), /There&#39;s nothing here/);
    assert.equal(tagsOf(nothing).filter(({ name }) => name === "script").length, 0);
  });

  it("takes the application's look, words and icons, and only those", () => {
    const terminal = stored(yaml`
      title: Which bus?
      tabs: [{id: a, label: A, icon: bus, buttons: [{id: ok, label: OK, icon: "🚌"}]}]
    `, {}, { hasIcon: () => true });
    const page = draw(terminal, {
      css: ":root { --terminal-accent: #004ae8; } </style><script>alert(1)</script>",
      words: { asks_for: "{agent} von {person} fragt", open_until: "Offen bis {time}" },
      icon: (name) => name === "bus" ? '<svg viewBox="0 0 1 1"></svg>' : undefined,
    });
    assert.ok(page.includes("--terminal-accent: #004ae8;"));
    assert.equal([...page.matchAll(/<\/style>/g)].length, 2, "the application's CSS ended the style early");
    assert.match(visible(page), /Ada von Jo fragt/);
    assert.match(visible(page), /Offen bis/);
    assert.ok(page.includes('<svg viewBox="0 0 1 1"></svg>'));
    assert.ok(page.includes("🚌"));
  });

  it("runs from right to left in the languages that do", () => {
    const html = (lang: string) => tagsOf(draw(stored(yaml`
      title: A
      lang: ${lang}
      tabs: [{id: a, label: A, buttons: [{id: ok, label: OK}]}]
    `)))[0]!.attributes;
    assert.deepEqual([html("ar"), html("he-IL"), html("arn"), html("de")], [{ lang: "ar", dir: "rtl" }, { lang: "he-IL", dir: "rtl" }, { lang: "arn" }, { lang: "de" }]);
  });
});
