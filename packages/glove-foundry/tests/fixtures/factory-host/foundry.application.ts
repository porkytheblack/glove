import type { Effect } from "effect";
import { applicationInFiles } from "../../../src/default-application.js";
import { defineApplication } from "../../../src/index.js";

const { data, conversationStore, name } = applicationInFiles(process.env.FACTORY_HOST_TEST_DIRECTORY!);
const { FACTORY_HOST_TEST_ADDED: folder, FACTORY_HOST_TEST_CODE: code } = process.env;

export default defineApplication({
  name,
  data,
  conversationStore,
  accountSessions: {
    identifier: "of-the-host",
    withSession: <A>({ accountId }: { readonly accountId: string }, use: (session: unknown) => Effect.Effect<A, unknown, never>) => use(`${accountId} with ${process.env.SEARCH_KEY}`),
  },
  ...(folder ? { factories: { folder, code: code === "1" } } : {}),
});
