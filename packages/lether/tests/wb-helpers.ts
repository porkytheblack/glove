import { execFileSync } from "node:child_process";

/** Live (not zombie) processes in a process group, by pid. Undefined when `ps` is unavailable. */
export function groupMembers(pgid: number): number[] | undefined {
  let listing: string;
  try {
    listing = execFileSync("ps", ["-eo", "pid=,pgid=,stat="], { encoding: "utf8" });
  } catch {
    return undefined;
  }
  return listing.split("\n").map((line) => line.trim().split(/\s+/)).filter((parts) => parts.length >= 3 && Number(parts[1]) === pgid && !parts[2]!.startsWith("Z")).map((parts) => Number(parts[0]));
}

/** Poll until `check` is true or `timeoutMs` passes. */
export async function until(check: () => boolean | Promise<boolean>, timeoutMs = 15_000, stepMs = 50): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
  return check();
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
