/**
 * gallery <dir> [--file index.html] [--title text]
 *
 * Writes one static page over the studio attempts in <dir> (the --out of
 * `trace`), with the images as files beside it.
 */
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { writeGallery } from "./gallery.js";

const argv = process.argv.slice(2).filter((arg, index) => !(arg === "--" && index === 0));
const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { file: { type: "string", default: "index.html" }, title: { type: "string" } } });
const out = positionals[0];
if (!out) {
  process.stderr.write("Usage: gallery <dir> [--file index.html] [--title text]\n");
  process.exit(2);
}
const written = writeGallery(out, values.file, values.title);
const size = (path: string): number => statSync(path).isDirectory() ? readdirSync(path).reduce((sum, name) => sum + size(join(path, name)), 0) : statSync(path).size;
process.stdout.write(`Wrote ${written.path} (${(written.bytes / 1024).toFixed(0)} KB); the directory holds ${(size(out) / 1024 / 1024).toFixed(1)} MB in all.\n`);
