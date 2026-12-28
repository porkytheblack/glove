// Reports what a handler can reach from inside the executor.
import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { Worker } from "node:worker_threads";

const attempt = async (what) => {
  try {
    return await what();
  } catch (error) {
    return error.code ?? String(error.message);
  }
};

export default async function probe({ outside, folder }) {
  return {
    environment: Object.keys(process.env).filter((name) => name !== "__CF_USER_TEXT_ENCODING"),
    arguments: process.argv.slice(2),
    read: await attempt(async () => (await readFile(outside, "utf8")).length),
    write: await attempt(async () => { await writeFile(`${folder}/../written-by-handler`, "x"); return "written"; }),
    spawn: await attempt(() => new Promise((done, fail) => spawn("/bin/echo", ["x"]).on("error", fail).on("exit", () => done("spawned")))),
    worker: await attempt(() => { new Worker("0", { eval: true }).terminate(); return "started"; }),
    debugger: await attempt(async () => { const { open } = await import("node:inspector"); open(0); return "open"; }),
    report: await attempt(() => { process.report.writeReport(); return "written"; }),
    snapshot: await attempt(async () => { const { writeHeapSnapshot } = await import("node:v8"); return writeHeapSnapshot(); }),
  };
}
