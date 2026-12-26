// What runs in the page of a terminal: it sends what the person does and
// keeps the page in step with the host.
//
// It knows nothing about the document. The host draws the page, and when the
// terminal changes this asks for it again and puts it in place of the old one.
//
// After a change here: pnpm --filter glove-terminals client

import type { ActReply, ActRequest, TerminalAct, TerminalObject } from "../terminal";

/** What the person has put in, by the name of the input. It outlives a new drawing of the page. */
type Given =
  | { readonly text: string }
  | { readonly chosen: ReadonlyArray<string>; readonly added?: ReadonlyArray<{ readonly file: string; readonly name: string }> }
  | { readonly place: { readonly lat: number; readonly lng: number; readonly accuracy_m: number } };

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

const main = document.getElementById("terminal") as HTMLElement;
const words = JSON.parse(main.dataset.words!) as Record<string, string>;
const given = new Map<string, Given>();
/** A second tap this soon after the first is the same finger. */
const SAME_TAP_MS = 350;

let sending = false;
let composing = false;
/** The newest revision the host has told of. */
let newest = 0;
let chosenTab: string | undefined;
let askedAt = 0;
let hiddenAt = 0;
let stream: EventSource | undefined;

const all = <T extends HTMLElement = HTMLElement>(selector: string, within: ParentNode = main) => [...within.querySelectorAll<T>(selector)];
const revision = () => Number(main.dataset.revision);
const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });
const fill = (text: string, name: string) => text.replace("{name}", name);

// ─── Doing something ──────────────────────────────────────────────────────────

main.addEventListener("click", (event) => {
  const target = (event.target as Element).closest<HTMLElement>("button");
  if (!target || sending) return;
  const { button, tap, item, locate, asks, sure, back, remove } = target.dataset;
  if (target.getAttribute("role") === "tab") choose(target.id.slice("option-".length));
  else if (locate) shareLocation(target, locate);
  else if (remove !== undefined) removeFile(target, remove);
  else if (back !== undefined) askAgain(target);
  else if (asks !== undefined) ask(target);
  else if (sure !== undefined && performance.now() - askedAt < SAME_TAP_MS) return;
  else if (button !== undefined) void press(target);
  else if (tap !== undefined) void send({ act: "tap", tab: tap, item: item! }, target);
});

/** The first tap of a button that wants two: show its question. */
function ask(button: HTMLElement): void {
  const question = button.parentElement!.querySelector<HTMLElement>(".sure")!;
  question.hidden = false;
  askedAt = performance.now();
  question.querySelector<HTMLElement>("[data-sure]")!.focus();
}

function askAgain(back: HTMLElement): void {
  const press = back.closest<HTMLElement>(".press")!;
  press.querySelector<HTMLElement>(".sure")!.hidden = true;
  press.querySelector<HTMLElement>("[data-asks]")!.focus();
}

async function press(button: HTMLElement): Promise<void> {
  const { tab, button: id, item, skips } = button.dataset;
  const ticket = button.closest<HTMLElement>(".ticket")!;
  const act = { act: "tap" as const, tab: tab!, button: id!, ...(item === undefined ? {} : { item }) };
  if (item !== undefined) return send(act, button);
  const { inputs, secrets, wrong } = collect(ticket);
  if (wrong.length && skips === undefined) return showProblems(ticket, wrong);
  return send({ ...act, inputs, ...(Object.keys(secrets).length ? { secrets } : {}) }, button);
}

async function send(act: TerminalAct, button: HTMLElement): Promise<void> {
  const ticket = button.closest<HTMLElement>(".ticket")!;
  const tab = ticket.dataset.tab!;
  sending = true;
  main.dataset.sending = "";
  button.classList.add("pressed");
  say(tab, words.sending!);
  try {
    const reply = await deliver({ key: newKey(), revision: revision(), acts: [act] });
    if (reply === "gone") return location.reload();
    if (typeof reply === "string") return say(tab, words[reply]!, true);
    if (reply.outcome === "invalid") return showProblems(ticket, reply.problems ?? []);
    if (reply.outcome === "sign_in") return say(tab, words.sign_in_first!, true, reply.sign_in_url);
    const answered = reply.outcome === "answered";
    await redraw(answered ? tab : undefined);
    if (answered || reply.outcome === "done") return;
    // Too late: how it was answered says more than a message. Only when nothing was does the person need words.
    const receipt = all(".receipt")[0];
    if (receipt && !reply.terminal.links.acts) comeTo(receipt);
    else say(tab, words[reply.outcome] ?? words.unchanged!, true);
  } finally {
    sending = false;
    delete main.dataset.sending;
    button.classList.remove("pressed");
    follow();
    void catchUp();
  }
}

/** Send a request until there is a reply. The key makes sure that it counts once, however often it arrives. */
async function deliver(request: ActRequest): Promise<ActReply | "gone" | "offline" | "busy"> {
  for (let wait = 600; ; wait *= 2) {
    const response = await fetch(main.dataset.acts!, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request), signal: AbortSignal.timeout(20_000),
    }).catch(() => undefined);
    const reply = response && (response.ok || response.status === 401) ? await response.json().catch(() => undefined) as ActReply | undefined : undefined;
    if (reply?.outcome) return reply;
    if (response && response.status >= 400 && response.status < 500 && response.status !== 429) return "gone";
    if (wait > 3_000) return response?.status === 429 ? "busy" : "offline";
    await pause(wait);
  }
}

function newKey(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function say(tab: string, text: string, wrong = false, link?: string): void {
  const ticket = all(".ticket").find((one) => one.dataset.tab === tab);
  let place = ticket?.querySelector<HTMLElement>(".says");
  if (!place) {
    place = document.createElement("p");
    place.className = "says notice";
    place.setAttribute("role", "status");
    (ticket ?? main).append(place);
  }
  place.textContent = text;
  place.toggleAttribute("data-wrong", wrong);
  if (!link) return;
  const anchor = document.createElement("a");
  anchor.href = link;
  anchor.textContent = words.sign_in!;
  place.append(" ", anchor);
}

// ─── Inputs ───────────────────────────────────────────────────────────────────

const nameOf = (field: HTMLElement) => `${field.closest<HTMLElement>(".ticket")!.dataset.tab}/${field.dataset.input}`;
const controls = (field: HTMLElement) => all<Field>("input:not([type=file]), textarea, select", field);
const picked = (field: HTMLElement) => all<HTMLInputElement>("input:checked", field).map((one) => one.value);

for (const type of ["input", "change"]) main.addEventListener(type, (event) => {
  const control = event.target as Field;
  const field = control.closest<HTMLElement>(".field");
  if (!field) return;
  if (control.type === "file") {
    if (type === "change") void addFiles(field, control as HTMLInputElement);
    return;
  }
  const before = given.get(nameOf(field));
  const added = before && "added" in before && before.added ? { added: before.added } : {};
  if (control instanceof HTMLSelectElement) given.set(nameOf(field), { chosen: [...control.selectedOptions].map((one) => one.value).filter(Boolean) });
  else if (control.type === "checkbox" || control.type === "radio") given.set(nameOf(field), { chosen: picked(field), ...added });
  else given.set(nameOf(field), { text: control.value });
  showProblem(field, "");
});

/** What the inputs of a ticket hold. The host reads it once more and has the last word. */
function collect(ticket: HTMLElement) {
  const inputs: Record<string, unknown> = {};
  const secrets: Record<string, string> = {};
  const wrong: Array<{ input: string; problem: string }> = [];
  for (const field of all(".field", ticket)) {
    const { input, kind, multiple } = field.dataset as { input: string; kind: string; multiple?: string };
    const control = controls(field)[0];
    const own = given.get(nameOf(field));
    if (kind === "location") inputs[input] = own && "place" in own ? own.place : null;
    else if (kind === "file") {
      const files = [...picked(field), ...(own && "added" in own ? own.added ?? [] : []).map((one) => one.file)];
      inputs[input] = files.length ? files : null;
    } else if (kind === "choice") {
      const chosen = control instanceof HTMLSelectElement ? [...control.selectedOptions].map((one) => one.value).filter(Boolean) : picked(field);
      inputs[input] = !chosen.length ? null : multiple === undefined ? chosen[0] : chosen;
    } else if (control!.validity.badInput) wrong.push({ input, problem: control!.validationMessage });
    else if (kind === "secret") { if (control!.value) secrets[input] = control!.value; }
    else inputs[input] = control!.value === "" ? null : kind === "number" ? Number(control!.value) : control!.value;
  }
  return { inputs, secrets, wrong };
}

function showProblems(ticket: HTMLElement, problems: ReadonlyArray<{ readonly input: string; readonly problem: string }>): void {
  for (const field of all(".field", ticket)) showProblem(field, problems.filter((one) => one.input === field.dataset.input).map((one) => one.problem).join(" "));
  const first = all(".field[data-wrong]", ticket)[0];
  const others = problems.filter((one) => !all(".field", ticket).some((field) => field.dataset.input === one.input)).map((one) => one.problem);
  say(ticket.dataset.tab!, others.join(" ") || words.invalid!, true);
  (first?.querySelector<HTMLElement>("input, textarea, select, button"))?.focus();
}

function showProblem(field: HTMLElement, problem: string): void {
  field.toggleAttribute("data-wrong", problem !== "");
  field.querySelector(".problem")!.textContent = problem;
  for (const control of controls(field)) control.setAttribute("aria-invalid", String(problem !== ""));
}

async function addFiles(field: HTMLElement, control: HTMLInputElement): Promise<void> {
  const name = nameOf(field);
  const tab = name.split("/", 1)[0]!;
  const files = [...control.files ?? []];
  control.value = "";
  for (const file of files) {
    say(tab, fill(words.uploading!, file.name));
    const form = new FormData();
    form.append("file", file);
    const response = await fetch(main.dataset.files!, { method: "POST", body: form }).catch(() => undefined);
    const reply = await response?.json().catch(() => undefined) as { file?: string; error?: string } | undefined;
    say(tab, "");
    const now = fieldNamed(name);
    if (!now) return;
    if (!reply?.file) { showProblem(now, reply?.error ?? words.offline!); return; }
    const before = given.get(name);
    const added = before && "added" in before && now.dataset.multiple !== undefined ? before.added ?? [] : [];
    given.set(name, { chosen: now.dataset.multiple === undefined ? [] : picked(now), added: [...added, { file: reply.file, name: file.name }] });
    showProblem(now, "");
    putBack(now);
  }
}

function removeFile(button: HTMLElement, file: string): void {
  const field = button.closest<HTMLElement>(".field")!;
  const own = given.get(nameOf(field));
  if (own && "chosen" in own) given.set(nameOf(field), { ...own, added: own.added?.filter((one) => one.file !== file) ?? [] });
  putBack(field);
  field.querySelector<HTMLElement>("input")?.focus();
}

function shareLocation(button: HTMLElement, precision: string): void {
  const name = nameOf(button.closest<HTMLElement>(".field")!);
  const exact = precision === "exact";
  const failed = () => { const field = fieldNamed(name); if (field) showProblem(field, words.no_location!); };
  if (!navigator.geolocation) return failed();
  navigator.geolocation.getCurrentPosition(({ coords }) => {
    // Two decimals are about a kilometre. The rest never leaves the device.
    const round = (value: number) => exact ? value : Math.round(value * 100) / 100;
    given.set(name, { place: { lat: round(coords.latitude), lng: round(coords.longitude), accuracy_m: Math.max(Math.round(coords.accuracy), exact ? 0 : 1_000) } });
    const field = fieldNamed(name);
    if (!field) return;
    showProblem(field, "");
    putBack(field);
  }, failed, { enableHighAccuracy: exact, timeout: 20_000 });
}

const fieldNamed = (name: string) => all(".field").find((field) => nameOf(field) === name);

/** Show in a field what the person had put in. */
function putBack(field: HTMLElement): void {
  const own = given.get(nameOf(field));
  if (!own) return;
  if ("place" in own) { field.querySelector(".hint")!.textContent = words.shared!; return; }
  if ("text" in own) { for (const control of controls(field)) control.value = own.text; return; }
  for (const control of controls(field)) {
    if (control instanceof HTMLSelectElement) for (const option of control.options) option.selected = own.chosen.includes(option.value);
    else (control as HTMLInputElement).checked = own.chosen.includes(control.value);
  }
  field.querySelector(".added")?.replaceChildren(...(own.added ?? []).map(({ file, name }) => {
    const [row, title, button] = [document.createElement("li"), document.createElement("span"), document.createElement("button")];
    title.textContent = name;
    button.type = "button";
    button.dataset.remove = file;
    button.textContent = "✕";
    button.setAttribute("aria-label", fill(words.remove!, name));
    row.append(title, button);
    return row;
  }));
}

// ─── The options ──────────────────────────────────────────────────────────────

function choose(tab: string, focus = false): void {
  const options = all("[role=tab]");
  if (!options.some((one) => one.id === `option-${tab}`)) return;
  chosenTab = tab;
  for (const option of options) {
    const own = option.id === `option-${tab}`;
    option.setAttribute("aria-selected", String(own));
    option.tabIndex = own ? 0 : -1;
    document.getElementById(option.getAttribute("aria-controls")!)!.hidden = !own;
    if (own) option.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (own && focus) option.focus();
  }
}

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") all(".sure:not([hidden]) [data-back]").forEach((back) => { back.click(); });
});

main.addEventListener("keydown", (event) => {
  const target = event.target as HTMLElement;
  // Nobody means to answer with the Enter key of a text field.
  if (event.key === "Enter" && target instanceof HTMLInputElement) return event.preventDefault();
  if (target.getAttribute("role") !== "tab") return;
  const options = all("[role=tab]");
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  const forward = getComputedStyle(main).direction === "rtl" ? -1 : 1;
  const next = step ? options[(options.indexOf(target) + step * forward + options.length) % options.length] : event.key === "Home" ? options[0] : event.key === "End" ? options.at(-1) : undefined;
  if (!next) return;
  event.preventDefault();
  choose(next.id.slice("option-".length), true);
});

// ─── In step with the host ────────────────────────────────────────────────────

/** Ask for the page again and put the terminal of it here. `answered` is the ticket this person has just answered. */
async function redraw(answered?: string): Promise<void> {
  const response = await fetch(location.href, { headers: { accept: "text/html" }, cache: "no-store" }).catch(() => undefined);
  if (!response || response.status >= 500 || response.status === 429) return;
  const next = new DOMParser().parseFromString(await response.text(), "text/html").getElementById("terminal");
  // It is gone, or the application wants something else first.
  if (!next?.dataset.revision) return location.reload();

  const focused = placeOf(document.activeElement);
  const scrolled = all(".options, .tickets").map((one) => one.scrollLeft);
  const receipts = all(".receipt").length;
  for (const { name } of [...main.attributes]) if (!next.hasAttribute(name)) main.removeAttribute(name);
  for (const { name, value } of next.attributes) main.setAttribute(name, value);
  main.replaceChildren(...next.childNodes);
  if (sending) main.dataset.sending = "";

  if (answered) for (const name of [...given.keys()]) if (name.startsWith(`${answered}/`)) given.delete(name);
  dress();
  // The host opens the option that was answered. Until then the person's own choice stays open.
  if (all(".receipt").length > receipts) chosenTab = undefined;
  if (chosenTab) choose(chosenTab);
  all(".options, .tickets").forEach((one, index) => { one.scrollLeft = scrolled[index] ?? 0; });
  if (answered) celebrate(answered);
  else if (focused) putFocus(focused);
}

function celebrate(answered: string): void {
  const ticket = all(".ticket").find((one) => one.dataset.tab === answered);
  const receipt = ticket?.querySelector<HTMLElement>(".receipt");
  if (!ticket || !receipt) return;
  ticket.dataset.fresh = "";
  // With several questions, the next one that is still open comes into view.
  const next = all(".ticket:not([data-answered]) .buttons")[0]?.closest<HTMLElement>(".ticket");
  comeTo(receipt, main.dataset.mode === "multi" ? next : undefined);
}

/** Bring a receipt before the person, also when they don't see the page but hear it. */
function comeTo(receipt: HTMLElement, instead?: HTMLElement | null): void {
  receipt.tabIndex = -1;
  receipt.focus({ preventScroll: true });
  (instead ?? receipt).scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}

/** Where the person is on the page, in words that hold for the next drawing of it. */
function placeOf(element: Element | null): { readonly selector: string; readonly from?: number; readonly to?: number } | undefined {
  if (!(element instanceof HTMLElement) || !main.contains(element)) return undefined;
  const { tab, button, item, tap } = element.dataset;
  const exactly = (values: Record<string, string | undefined>) => Object.entries(values).map(([name, value]) => value === undefined ? "" : `[data-${name}="${CSS.escape(value)}"]`).join("");
  if (element.id) {
    const text = element instanceof HTMLTextAreaElement || (element instanceof HTMLInputElement && ["text", "tel", "password"].includes(element.type));
    return { selector: `#${CSS.escape(element.id)}`, ...(text ? { from: element.selectionStart!, to: element.selectionEnd! } : {}) };
  }
  if (element instanceof HTMLInputElement) return { selector: `input[name="${CSS.escape(element.name)}"][value="${CSS.escape(element.value)}"]` };
  return button ?? tap ? { selector: `button${exactly({ tab, button, item, tap })}` } : undefined;
}

function putFocus({ selector, from, to }: NonNullable<ReturnType<typeof placeOf>>): void {
  const element = main.querySelector<HTMLElement>(selector);
  element?.focus({ preventScroll: true });
  if (from !== undefined && (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) element.setSelectionRange(from, to!);
}

/** Do for a new drawing what only a browser can: the person's own time, and what they had put in. */
function dress(): void {
  for (const time of all<HTMLTimeElement>("time")) {
    const day = time.dataset.day !== undefined;
    time.textContent = new Intl.DateTimeFormat(undefined, day ? { dateStyle: "medium", timeZone: "UTC" } : { dateStyle: "medium", timeStyle: "short" }).format(new Date(time.dateTime));
  }
  for (const field of all(".field")) putBack(field);
}

/** Hear of changes. The host ends the connection when nothing can change any more, and a browser connects again by itself until then. */
function follow(): void {
  if (!main.dataset.stream || (stream && stream.readyState !== EventSource.CLOSED)) return;
  stream = new EventSource(main.dataset.stream);
  stream.addEventListener("terminal", (event) => {
    newest = Math.max(newest, (JSON.parse((event as MessageEvent<string>).data) as TerminalObject).revision);
    void catchUp();
  });
}

let catching = false;
async function catchUp(): Promise<void> {
  if (catching || sending || composing || newest <= revision()) return;
  catching = true;
  const before = newest;
  await redraw();
  catching = false;
  if (newest > before) void catchUp();
}

main.addEventListener("compositionstart", () => { composing = true; });
main.addEventListener("compositionend", () => { composing = false; void catchUp(); });
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  follow();
  // A phone cuts the connection of a page it doesn't show.
  if (Date.now() - hiddenAt > 5_000 && main.dataset.stream && !sending) void redraw();
});
addEventListener("pageshow", (event) => { if (event.persisted && !sending) void redraw(); });

if (main.dataset.revision) {
  dress();
  follow();
}
