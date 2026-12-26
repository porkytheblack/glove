import { join } from "node:path";
import { Effect, Schema } from "effect";
import { FileCacheStore } from "glove-caches/file";
import { FileTerminalFiles } from "glove-terminals/file";
import { defineApplication } from "../../src/application.js";
import { defineInboundRoute } from "../../src/authoring.js";
import { defineAgentApplication } from "../../src/capabilities.js";
import { defineConnection } from "../../src/connection.js";
import { FileFoundryDataAdapter } from "../../src/file-data.js";
import { defineTransmission, defineTransmissionEvent } from "../../src/integration.js";

// A small shop: its application, and the one channel by which payments come in.
// The runtime, the daemon and every run each make the application themselves.
export const shopApplication = (directory: string) => defineApplication({
  name: "Shop",
  data: new FileFoundryDataAdapter({ file: join(directory, "foundry.json") }),
  // Everybody in a workspace works for the same person, unless their context says for whom.
  owner: ({ context, workspaceId }) => typeof context.owner === "string" ? context.owner : workspaceId,
  terminals: { url: ({ token }) => `https://go.example.com/t/${token}`, files: new FileTerminalFiles({ directory: join(directory, "files") }) },
  caches: new FileCacheStore({ directory: join(directory, "caches") }),
  approvals: { waitMs: 300 },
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

export const paymentsApp = defineAgentApplication({
  id: "payments-app",
  description: "Payments",
  inbound: [payments],
  connections: [defineConnection({
    id: "payments-listener",
    description: "Listener",
    transmissions: [payments],
    connect: (context) => Effect.gen(function* () {
      yield* context.ready();
      yield* Effect.never;
    }),
  })],
});

export const paymentsRoute = defineInboundRoute({
  id: "payments-inbound",
  transmission: payments,
  visibility: "workspace",
  enabled: true,
  config: {},
});
