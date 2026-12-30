import { existsSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { Effect, Schema } from "effect";
import { defineInboundRoute } from "../../../src/authoring.js";
import { defineAgentApplication } from "../../../src/capabilities.js";
import { defineConnection } from "../../../src/connection.js";
import { defineTransmission, defineTransmissionEvent } from "../../../src/integration.js";
import { composePlaybook, definePlaybookAction } from "../../../src/playbook.js";

const received = defineTransmissionEvent({ id: "received", direction: "inbound" });

const mail = defineTransmission({
  id: "mail",
  name: "Mail",
  description: "What comes in",
  events: [received],
  inbound: { config: Schema.Struct({}), event: Schema.Struct({ id: Schema.String }), classify: () => Effect.succeed(received) },
});

/** Its socket breaks once the file `break-connection` is there, and nobody listens for that. */
export const mailbox = defineAgentApplication({
  id: "mailbox",
  description: "A mailbox",
  inbound: [mail],
  connections: [defineConnection({
    id: "listener",
    description: "Listens for mail",
    transmissions: [mail],
    connect: (context) => Effect.gen(function* () {
      yield* context.ready();
      const file = join(process.env.FOUNDRY_TEST_DIR!, "break-connection");
      const watching = setInterval(() => {
        if (!existsSync(file)) return;
        rmSync(file);
        clearInterval(watching);
        connect(1, "127.0.0.1");
      }, 20);
      yield* Effect.never.pipe(Effect.ensuring(Effect.sync(() => clearInterval(watching))));
    }),
  })],
});

export const route = defineInboundRoute({ id: "mail-inbound", transmission: mail, visibility: "workspace", enabled: true, config: {} });

export const readMail = composePlaybook({
  name: "read-mail",
  transmission: mail,
  match: { event: received, routes: [route] },
  directives: [{ action: definePlaybookAction({ id: "read" }), instruction: "Read it." }],
  applications: [mailbox],
});
