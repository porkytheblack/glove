// The parameters of the tools, as JSON Schema.
//
// They show a model what it can write. What it did write is read and checked
// by the host itself, which can say more about what is wrong with it.

import type { JsonSchema } from "./template";

const some = (schema: JsonSchema, description?: string): JsonSchema => description ? { ...schema, description } : schema;
const text = (description?: string) => some({ type: "string" }, description);
const flag = (description?: string) => some({ type: "boolean" }, description);
const word = (words: ReadonlyArray<string>, description?: string) => some({ type: "string", enum: words }, description);
const list = (items: JsonSchema, description?: string) => some({ type: "array", items }, description);
const fields = (properties: Record<string, JsonSchema>, required: ReadonlyArray<string> = [], description?: string) =>
  some({ type: "object", properties, ...(required.length ? { required } : {}) }, description);
/** Fields with names of the author's own. */
const free = (description?: string) => some({ type: "object", additionalProperties: true }, description);
const anything = (description: string): JsonSchema => ({ description });

const when = free("Hides this while it doesn't hold: {exists: path}, {equals: {path, value}}, {in: {path, values}}, {not: …}, {all: […]} or {any: […]}.");

const button = fields({
  id: text(),
  label: text(),
  style: word(["primary", "danger"], "primary for the one you recommend, danger for what deletes or can't be undone."),
  value: anything("What you want back when it is pressed, such as a fare code."),
  confirm: text("Words for a second tap: the first shows them, the second acts. For anything final."),
  quiet: flag("You are told, and no line is left in the chat."),
  skip_inputs: flag("It can be pressed with nothing filled in, as \"Not now\" should be."),
  action: fields({ tool: text(), input: free(), account: text() }, ["tool"],
    "One call to a tool of yours, made with the answer. {{$inputs.seats}} in its input is what was given in the input seats."),
  on_tap: list(free(), "What a tap does when it isn't the answer: {op: write, cache, write: […]}, {op: emit, event, payload}, {op: set, key, value}, {op: toggle, key, value}, {op: push, layer}, {op: pop}. A button without this gives the answer; with it, add {op: decide} for that."),
  icon: text(),
  when,
}, ["id", "label"]);

const input = fields({
  id: text(),
  kind: word(["text", "number", "email", "phone", "date", "choice", "file", "location", "secret"], "You never see the value of a secret, only a reference to it."),
  label: text(),
  required: flag(),
  initial: anything("Fills it in beforehand."),
  placeholder: text(),
  multiline: flag(),
  options: list(fields({ id: text(), label: text(), detail: text() }, ["id", "label"]), "Of a choice."),
  multiple: flag("More than one option or file."),
  display: word(["list", "menu"]),
  accept: list(text(), "Kinds of file, such as image/* or .pdf."),
  precision: word(["approximate", "exact"], "Of a location."),
  bind: text("With layers: the state key it is tied to. Its own id when left out."),
  when,
}, ["id", "kind", "label"]);

const fact = fields({ name: text(), value: text(), kind: word(["price", "time", "link"]), icon: text(), tone: text() });

const tab = fields({
  id: text("Lower-case letters, digits, - and _."),
  label: text(),
  headline: fields({ value: text(), caption: text("Such as \"per night\"."), kind: word(["price", "time"]), tone: text() }, [], "The value that decides."),
  summary: text("One line."),
  content: text("Markdown, without HTML."),
  facts: list(fact),
  images: list(fields({ url: text("https only."), file: text(), alt: text() })),
  files: list(fields({ file: text("The id of a stored file."), name: text() }, ["file"])),
  list: fields({
    items: list(free(), "Each with an id. They can hold title, detail, value, badge, image, icon and facts."),
    from: text("Instead of items: the rows or state key that holds them."),
    title: text("How one item is drawn: {{$item.name}} reads its field name. The same for the next five."),
    detail: text(), value: text(), badge: text(), image: text(), icon: text(),
    facts: list(fact),
    section: text("A heading over neighbours that have the same one."),
    buttons: list(button, "On every item. They need on_tap, and never give the answer."),
    on_tap: list(free(), "What tapping an item does."),
    when,
  }, [], "Things to go through."),
  source: fields({ url: text(), name: text(), read_at: text() }, [], "Where you read the facts."),
  inputs: list(input, "What you ask for."),
  buttons: list(button, "Each gives the answer, with the values of this tab's inputs."),
  icon: text("An icon name, or one emoji."),
  tone: text("accent, positive, negative, warning, info, muted or a hex colour."),
  when,
}, ["id", "label"]);

const DOCUMENT: Record<string, JsonSchema> = {
  title: text("The question in a few words."),
  prompt: text("One or two sentences above the options."),
  mode: word(["single", "multi"], "single: the first answer settles it. multi: every tab with a button needs its own."),
  layout: word(["tabs", "carousel", "compare"], "How the tabs are drawn. compare puts them side by side."),
  tabs: list(tab, "The options, or in multi mode the questions."),
  expires: text("How long it stays open: 90m, 12h, 3d, or a moment. 3d when left out."),
  lang: text("Such as en or sw."),
  rows: free("Records from your caches, by a name of your choice: {unpaid: {cache: shop, query: unpaid, args: {…}}}. A list shows them with from: unpaid, and they stay up to date."),
  state: free("With layers: keys and their first values, which every part reads as {{key}} or {{places.@selected.price}} and a tap can change."),
  layers: list(free(), "Instead of tabs, to fill the screen: panels over the background. Each has a tab's fields with title instead of label, a kind (rail, sheet, detail, form, confirm), and selected: the state key that the id of a tapped item is written to."),
  background: free("With layers: {type: map, bind: {pins: places, selected: chosen}, on: {select: [{op: push, layer: place}]}}. Pins are entries with id, lat and lng. Other types are photo, with images and index bound, and plain."),
  stack: list(text(), "The layers open at first."),
  door: fields({ line: text(), icon: text(), open: text("The words on its button.") }, [], "The card a full screen leaves in the chat."),
};

const terminalId = text("The id you were given when it opened, such as trm_4Kq9.");

export function openParameters(templates: boolean): JsonSchema {
  return fields({
    ...DOCUMENT,
    ...(templates ? { template: text("A template to start from, instead of describing it all."), data: free("What the template is filled with.") } : {}),
  });
}

export const UPDATE_PARAMETERS = fields({
  terminal: terminalId,
  change: free("Only the fields that differ, as in glove_terminal_open. tabs, layers, inputs, buttons and options are matched by id: one with a new id is added, and remove: true takes one away. null takes a field away. Any other list is replaced whole. A key in state can be a path, such as places.p2.price."),
}, ["terminal", "change"]);

export const CHECK_PARAMETERS = fields({
  terminal: text("Its id. Left out, your latest terminals are listed."),
  close: flag("Close it, because no answer is needed any more. You are not told of this again."),
});

export const ANSWER_PARAMETERS = fields({
  terminal: terminalId,
  tab: text("The id of the tab, or of the layer. Can be left out when there is only one."),
  button: text("The id of the button they chose."),
  inputs: free("What they gave for the tab's inputs, by id. Only what they said, never a guess."),
}, ["terminal", "button"]);

export const SAVE_PARAMETERS = fields({
  template: text("A name for it: lower-case letters, digits, - and _."),
  about: text("What it is for, in a sentence."),
  terminal: text("The id of a terminal to keep as it was opened."),
  document: free("Instead of terminal: the fields of a terminal, with holes such as {{$data.total}} for what changes."),
  data: free("A JSON Schema of an object that says what fills those holes."),
}, ["template", "about"]);

export const ICONS_PARAMETERS = fields({ query: text("What it should show, such as \"train\".") }, ["query"]);
