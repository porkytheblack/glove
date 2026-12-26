import { timingSafeEqual } from "node:crypto";
import { Effect } from "effect";
import { FileFoundryDataAdapter, defineApplication, type FoundryRequestAuthorizationAdapter } from "glove-foundry";
import { statePath } from "./src/paths.js";

/**
 * Projects, sessions, approvals and run history, in the project's own state
 * directory (one JSON file). Leather runs one Foundry runtime per project on
 * one machine, which is what this adapter is for.
 */
export const data = new FileFoundryDataAdapter({ file: statePath("foundry.json") });

const token = process.env.LEATHER_SERVER_TOKEN;
const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** `leather serve --host 0.0.0.0` needs a token; clients send `Bearer $LEATHER_SERVER_TOKEN`. */
const requestAuthorization: FoundryRequestAuthorizationAdapter | undefined = token
  ? {
      identifier: "leather",
      challenge: 'Bearer realm="Leather"',
      authorize: ({ path, authorization }) =>
        Effect.succeed(path === "/health" || (authorization?.startsWith("Bearer ") === true && same(authorization.slice(7), token))),
    }
  : undefined;

export default defineApplication({
  name: "Leather",
  data,
  // Someone at a terminal answers approvals: give them time to read the diff
  // before the run suspends. A later answer still resumes the run.
  approvals: { waitMs: 30 * 60_000 },
  ...(requestAuthorization ? { requestAuthorization } : {}),
});
