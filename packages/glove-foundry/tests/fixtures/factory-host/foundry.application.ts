import type { Effect } from "effect";
import { SqliteAdapter } from "station-adapter-sqlite";
import { applicationInFiles } from "../../../src/default-application.js";
import { defineApplication } from "../../../src/index.js";

const { data, conversationStore, name } = applicationInFiles(process.env.FACTORY_HOST_TEST_DIRECTORY!);
const { FACTORY_HOST_TEST_ADDED: folder, FACTORY_HOST_TEST_CODE: code, FACTORY_HOST_TEST_QUEUE: dbPath } = process.env;

export default defineApplication({
  name,
  data,
  conversationStore,
  ...(dbPath ? { runQueue: () => new SqliteAdapter({ dbPath }) } : {}),
  accountSessions: {
    identifier: "of-the-host",
    withSession: <A>({ accountId }: { readonly accountId: string }, use: (session: unknown) => Effect.Effect<A, unknown, never>) => use(`${accountId} with ${process.env.SEARCH_KEY}`),
  },
  ...(folder ? { factories: { folder, code: code === "1" } } : {}),
});
