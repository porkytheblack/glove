import { join } from "node:path";
import { Effect, Schema } from "effect";
import { FileCacheStore } from "glove-caches/file";
import { FileTerminalFiles } from "glove-terminals/file";
import { defineApplication, type FoundryApplicationOptions } from "../../src/application.js";
import { defineInboundRoute } from "../../src/authoring.js";
import { defineAgentApplication } from "../../src/capabilities.js";
import { defineConnection } from "../../src/connection.js";
import { FileFoundryDataAdapter } from "../../src/file-data.js";
import { defineTransmission, defineTransmissionEvent } from "../../src/integration.js";
import type { FoundryApplicationTerminals } from "../../src/terminals.js";

// A small shop: its application, and what comes in, which is payments and
// messages. The runtime, the daemon and every run each make the application
// themselves.

/** Whose number it is. The shop keeps nobody's but these. */
export const numbers = { "+351 910 000 001": "acme", "+351 910 000 002": "usr_omar" } as const;

export const shopTerminals = (directory: string): FoundryApplicationTerminals => ({
  url: ({ token }) => `https://go.example.com/t/${token}`, files: new FileTerminalFiles({ directory: join(directory, "files") }),
});

export const shopApplication = (directory: string, more: Partial<FoundryApplicationOptions> = {}) => defineApplication({
  name: "Shop",
  data: new FileFoundryDataAdapter({ file: join(directory, "foundry.json") }),
  // Everybody in a workspace works for the same person, unless their context says for whom.
  owner: ({ context, workspaceId }) => typeof context.owner === "string" ? context.owner : workspaceId,
  sender: ({ event }) => numbers[(event as { readonly from?: keyof typeof numbers }).from!],
  terminals: shopTerminals(directory),
  caches: new FileCacheStore({ directory: join(directory, "caches") }),
  approvals: { waitMs: 300 },
  ...more,
});

export const paymentReceived = defineTransmissionEvent({ id: "received", direction: "inbound" });

export const payments = defineTransmission({
  id: "payments",
  name: "Payments",
  description: "Money that came in",
  events: [paymentReceived],
  inbound: {
    config: Schema.Struct({}),
    event: Schema.Struct({ id: Schema.String, invoice: Schema.String, amount: Schema.Number, at: Schema.String }),
    classify: () => Effect.succeed(paymentReceived),
  },
});

export const messageReceived = defineTransmissionEvent({ id: "message", direction: "inbound" });

export const messages = defineTransmission({
  id: "messages",
  name: "Messages",
  description: "What people write to the shop's number",
  events: [messageReceived],
  inbound: {
    config: Schema.Struct({}),
    event: Schema.Struct({ from: Schema.String, text: Schema.String }),
    classify: () => Effect.succeed(messageReceived),
  },
});

export const paymentsApp = defineAgentApplication({
  id: "payments-app",
  description: "Payments and messages",
  inbound: [payments, messages],
  connections: [defineConnection({
    id: "payments-listener",
    description: "Listener",
    transmissions: [payments, messages],
    connect: (context) => Effect.gen(function* () {
      yield* context.ready();
      yield* Effect.never;
    }),
  })],
});

export const messagesRoute = defineInboundRoute({
  id: "messages-inbound",
  transmission: messages,
  visibility: "workspace",
  enabled: true,
  config: {},
});

export const paymentsRoute = defineInboundRoute({
  id: "payments-inbound",
  transmission: payments,
  visibility: "workspace",
  enabled: true,
  config: {},
});
