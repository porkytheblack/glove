/**
 * Which of the programs the studio checks use are on this machine.
 */
import { execFileSync } from "node:child_process";
import { cleanEnv } from "../fixture.js";

function works(program: string, args: string[]): string | undefined {
  try {
    const out = execFileSync(program, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: cleanEnv(), timeout: 30_000 });
    return out.trim() || "ok";
  } catch (cause) {
    const err = cause as { stderr?: string; status?: number };
    // pdftotext -v prints its version on stderr and exits 0 or 99 depending on the build.
    if (typeof err.stderr === "string" && /version/i.test(err.stderr) && err.status !== undefined) return err.stderr.trim().split("\n")[0];
    return undefined;
  }
}

const memo = new Map<string, string | undefined>();
function cached(key: string, probe: () => string | undefined): string | undefined {
  if (!memo.has(key)) memo.set(key, probe());
  return memo.get(key);
}

/** python3 with pypdf (reading the PDF's structure). */
export const hasPypdf = (): string | undefined => cached("pypdf", () => works("python3", ["-I", "-c", "import pypdf; print('pypdf', pypdf.__version__)"]));
/** python3 with reportlab (the reference solver writes its PDF with it). */
export const hasReportlab = (): string | undefined => cached("reportlab", () => works("python3", ["-I", "-c", "import reportlab; print('reportlab', reportlab.Version)"]));
export const hasPoppler = (): string | undefined => cached("poppler", () => {
  for (const program of ["pdftotext", "pdftoppm", "pdffonts"]) if (!works(program, ["-v"])) return undefined;
  return works("pdftotext", ["-v"]);
});

/** Programs a report check needs that are missing, by name. */
export function missingForReport(): string[] {
  const missing: string[] = [];
  if (!hasPypdf()) missing.push("python3 with pypdf");
  if (!hasPoppler()) missing.push("poppler-utils (pdftotext, pdftoppm, pdffonts)");
  return missing;
}
