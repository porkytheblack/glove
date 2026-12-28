// Turns src/web/client.ts, which runs in the browser, into the text the page
// is served with. Run it after a change there: pnpm --filter glove-terminals client

import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const at = (path) => fileURLToPath(new URL(path, import.meta.url));

export async function clientScript() {
  const { outputText } = ts.transpileModule(await readFile(at("../src/web/client.ts"), "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, removeComments: true },
  });
  // A script in a page ends at the first `</script`, wherever it stands.
  if (/<\/script|<!--/i.test(outputText)) throw new Error("The script holds text that would end it early in a page.");
  return `// Made from client.ts by scripts/client.mjs. Don't edit it here.\n\nexport const CLIENT = ${JSON.stringify(outputText.replace(/^export \{\};?\n?/m, "").replace(/^\s+/gm, ""))};\n`;
}

if (process.argv[1] === at("client.mjs")) await writeFile(at("../src/web/client.generated.ts"), await clientScript());
