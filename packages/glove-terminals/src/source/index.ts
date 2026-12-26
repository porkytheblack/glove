import { readJson } from "./json";
import { SOURCE_FORMATS, SourceError, type SourceFormat, type SourceNode } from "./node";
import { readToml } from "./toml";
import { readXml } from "./xml";
import { readYaml } from "./yaml";

export { SOURCE_FORMATS, SourceError, dataSource, plainObject, type SourceFormat, type SourceNode } from "./node";

const READERS: Record<SourceFormat, (text: string) => SourceNode> = { yaml: readYaml, json: readJson, toml: readToml, xml: readXml };

export function isSourceFormat(name: string): name is SourceFormat {
  return (SOURCE_FORMATS as ReadonlyArray<string>).includes(name);
}

/** Read text in one of the four formats. Throws a {@link SourceError} that says where it can't be read. */
export function readSource(text: string, format: SourceFormat = "yaml"): SourceNode {
  return READERS[format](text);
}

/**
 * What can be read of text that is still being written, up to its last whole
 * line. Undefined while that much can't be read, such as in the middle of a
 * quoted text that takes several lines; what was read before still holds.
 */
export function readPartialSource(text: string, format: SourceFormat = "yaml"): SourceNode | undefined {
  const whole = text.slice(0, text.lastIndexOf("\n") + 1);
  try {
    if (format === "json") return readJson(whole, true);
    if (format === "xml") return readXml(whole, true);
    return READERS[format](whole);
  } catch (error) {
    if (error instanceof SourceError) return undefined;
    throw error;
  }
}
