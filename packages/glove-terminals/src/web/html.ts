// Writing HTML in which everything that comes from outside is escaped.

/** HTML that is finished. Anything else that goes into a page is escaped first. */
export class Html {
  constructor(readonly text: string) {}
}

export type Part = Html | string | number | false | null | undefined | ReadonlyArray<Part>;

export function html(strings: TemplateStringsArray, ...parts: Part[]): Html {
  return new Html(strings.reduce((text, string, index) => text + write(parts[index - 1]) + string));
}

/** Attributes, without the ones that are missing or false. */
export function attributes(given: Readonly<Record<string, string | number | boolean | undefined>>): Html {
  return new Html(Object.entries(given).map(([name, value]) => value === undefined || value === false ? "" : value === true ? ` ${name}` : ` ${name}="${escape(String(value))}"`).join(""));
}

export function escape(text: string): string {
  return text.replace(/[&<>"']/g, (one) => ESCAPED[one]!);
}

const ESCAPED: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

function write(part: Part): string {
  if (part === undefined || part === null || part === false) return "";
  if (part instanceof Html) return part.text;
  if (typeof part === "object") return part.map(write).join("");
  return escape(String(part));
}
