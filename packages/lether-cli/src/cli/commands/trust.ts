/** `lether trust`: what the project wants to run, and the user's decision about it. */
import { TrustStore, describeTrust } from "lether";
import { UsageError, str, type Values } from "../args.js";
import { projectContext } from "../context.js";
import { homeOf, projectRoot, write, type MainIo } from "../io.js";

export async function trustCommand(io: MainIo, values: Values, positionals: string[]): Promise<number> {
  const [action = "status", ...extra] = positionals;
  if (extra.length) throw new UsageError(`Unexpected ${extra.join(" ")}.`, "trust");
  const root = projectRoot(io, str(values.cwd));
  const home = homeOf(io);
  const context = await projectContext({ root, home, env: io.env });
  switch (action) {
    case "status": {
      const status = context.trust();
      if (values.json) {
        write(io.stdout, JSON.stringify({ state: status.state, root: status.root, items: status.items.map(({ kind, name, source, detail }) => ({ kind, name, source, detail })), changes: status.changes, errors: status.errors }));
        return 0;
      }
      write(io.stdout, describeTrust(status));
      if (status.state !== "trusted") write(io.stdout, "\nTrust it with: lether trust grant");
      return 0;
    }
    case "grant": {
      const before = context.trust();
      if (before.state === "trusted") {
        write(io.stdout, describeTrust(before));
        return 0;
      }
      // A person typed this command after seeing (or choosing not to see) the inventory: that is the answer trust waits for.
      write(io.stdout, describeTrust(before));
      new TrustStore({ home }).trust(context.root, context.extras);
      write(io.stdout, `\nTrusted ${context.root}. Any change to what it runs will ask again.`);
      return 0;
    }
    case "revoke": {
      new TrustStore({ home }).revoke(context.root);
      write(io.stdout, `${context.root} is no longer trusted.`);
      return 0;
    }
    default:
      throw new UsageError(`Unknown trust action ${action}.`, "trust");
  }
}
