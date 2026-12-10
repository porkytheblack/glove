/**
 * An ACP prompt (content blocks) as the text `Lether.run` takes.
 *
 * Lether's run takes text only, so images and audio cannot reach the model;
 * the adapter does not advertise them, and says so if a client sends them
 * anyway. Resource links are references: the adapter names them and leaves
 * reading to the agent's own tools, which are confined to the checkout.
 * Embedded resources are content the editor already holds (often an unsaved
 * buffer), so their text goes into the prompt, bounded.
 */
import { isAbsolute, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type * as acp from "@agentclientprotocol/sdk";

/** Per embedded resource, and for all of them together, in characters. */
export const MAX_RESOURCE_CHARS = 100_000;
export const MAX_CONTEXT_CHARS = 400_000;

export interface PromptText {
  /** What the user typed, text blocks joined. */
  typed: string;
  /** The text for `Lether.run`: typed text, then referenced files and embedded context. */
  text: string;
  /** What was left out, for the user. */
  dropped: string[];
}

/** A path for the prompt: relative to the checkout when inside it; undefined for a URI that is not a local file. */
function displayPath(uri: string, root: string): { path: string; inside: boolean } | undefined {
  let absolute: string;
  try {
    if (uri.startsWith("file:")) absolute = fileURLToPath(uri);
    else if (isAbsolute(uri)) absolute = uri;
    else return undefined;
  } catch {
    return undefined;
  }
  const rel = relative(root, absolute);
  const inside = rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  return { path: inside ? rel.split(sep).join("/") || "." : absolute, inside };
}

const attribute = (text: string): string => text.replace(/[&"<>]/g, (char) => ({ "&": "&amp;", '"': "&quot;", "<": "&lt;", ">": "&gt;" })[char]!);

export function promptText(blocks: ReadonlyArray<acp.ContentBlock>, root: string): PromptText {
  const typed: string[] = [];
  const references: string[] = [];
  const context: string[] = [];
  const dropped: string[] = [];
  let budget = MAX_CONTEXT_CHARS;
  for (const block of blocks) {
    switch (block.type) {
      case "text":
        typed.push(block.text);
        break;
      case "resource_link": {
        const where = displayPath(block.uri, root);
        if (!where) references.push(`- ${block.name} (${block.uri}): not a file in the project, so it cannot be read here`);
        else if (!where.inside) references.push(`- ${where.path}: outside the project, so it cannot be read here`);
        else references.push(`- ${where.path}`);
        break;
      }
      case "resource": {
        const resource = block.resource;
        const where = displayPath(resource.uri, root);
        const label = where ? where.path : resource.uri;
        if (!("text" in resource)) {
          dropped.push(`${label}: binary content is not read`);
          break;
        }
        let body = resource.text;
        let note = "";
        if (body.length > MAX_RESOURCE_CHARS) {
          body = body.slice(0, MAX_RESOURCE_CHARS);
          note = ` truncated="first ${MAX_RESOURCE_CHARS} characters"`;
        }
        if (body.length > budget) {
          dropped.push(`${label}: the prompt's context budget was used up`);
          break;
        }
        budget -= body.length;
        context.push(`<context source="${attribute(label)}"${note}>\n${body}\n</context>`);
        break;
      }
      case "image":
        dropped.push("an image: this agent reads text only");
        break;
      case "audio":
        dropped.push("audio: this agent reads text only");
        break;
      default:
        dropped.push(`a ${(block as { type?: string }).type ?? "unknown"} block this agent does not read`);
    }
  }
  const text = typed.join("");
  const parts = [text];
  if (references.length) parts.push(`Files the user referenced (read them with your tools if you need them):\n${references.join("\n")}`);
  if (context.length) parts.push(`Context the user attached from their editor. It may be newer than the file on disk, because the editor can hold unsaved changes:\n${context.join("\n")}`);
  return { typed: text, text: parts.filter(Boolean).join("\n\n"), dropped };
}
