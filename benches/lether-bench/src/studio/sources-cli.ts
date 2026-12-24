/**
 * sources [--skills-dir <checkout of github.com/anthropics/skills>] [--cache dir] [--origin from=to ...]
 *
 * Fetches the studio tasks' sources into the git-ignored cache and writes
 * its manifest. Without --skills-dir the skills repository is cloned (depth 1)
 * into the cache.
 */
import { parseArgs } from "node:util";
import { cacheDir, fetchSources } from "./sources.js";

const argv = process.argv.slice(2).filter((arg, index) => !(arg === "--" && index === 0));
const { values } = parseArgs({
  args: argv,
  options: {
    "skills-dir": { type: "string" },
    "skills-repo": { type: "string" },
    "no-skills": { type: "boolean", default: false },
    cache: { type: "string" },
    origin: { type: "string", multiple: true },
  },
});
const origins: Record<string, string> = {};
for (const pair of values.origin ?? []) {
  const at = pair.indexOf("=");
  if (at < 1) {
    process.stderr.write(`--origin takes from=to, for example https://openrouter.ai=http://127.0.0.1:4000 (got "${pair}")\n`);
    process.exit(2);
  }
  origins[pair.slice(0, at)] = pair.slice(at + 1);
}
const cache = values.cache ?? cacheDir();
const manifest = await fetchSources({
  cache,
  origins,
  ...(values["skills-dir"] ? { skillsDir: values["skills-dir"] } : {}),
  ...(values["skills-repo"] ? { skillsRepo: values["skills-repo"] } : {}),
  noSkills: values["no-skills"],
  log: (line) => process.stderr.write(`${line}\n`),
});
process.stdout.write(`${manifest.sources.length} documents${manifest.skills ? `, ${manifest.skills.skills.length} skills` : ""} in ${cache} (manifest.json).\n`);
if (manifest.problems.length) {
  process.stdout.write(`Problems:\n${manifest.problems.map((line) => `  ${line}`).join("\n")}\n`);
  process.exit(1);
}
