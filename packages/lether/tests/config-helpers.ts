import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** A fake home directory, so no test reads or writes the real one. */
export function tempHome(files: Record<string, string> = {}): string {
  const home = mkdtempSync(join(tmpdir(), "lether-home-"));
  writeFiles(home, files);
  return home;
}

export function writeFiles(base: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(base, path)), { recursive: true });
    writeFileSync(join(base, path), content);
  }
}

/** A git project at `<home>/<relative>`, committed, so instruction files above it are ancestors inside home. */
export function projectIn(home: string, relative: string, files: Record<string, string>): string {
  const root = join(home, relative);
  mkdirSync(root, { recursive: true });
  writeFiles(root, files);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "--quiet", "--initial-branch=main");
  git("-c", "user.name=Test", "-c", "user.email=test@localhost", "add", "-A");
  git("-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "--quiet", "--allow-empty", "-m", "initial");
  return root;
}

export const json = (value: unknown, indent: number | string = 2): string => `${JSON.stringify(value, null, indent)}\n`;
