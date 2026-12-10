/** What `main` reads and writes; tests pass their own. */
export interface MainIo {
  stdin: NodeJS.ReadableStream;
  stdout: NodeJS.WritableStream;
  stderr: NodeJS.WritableStream;
  env: Record<string, string | undefined>;
  cwd: string;
}

/** Run the lether command and return its exit code. */
export async function main(argv: ReadonlyArray<string>, io: MainIo): Promise<number> {
  io.stderr.write(`lether: nothing is implemented yet (${argv.length} argument${argv.length === 1 ? "" : "s"}).\n`);
  return 2;
}
