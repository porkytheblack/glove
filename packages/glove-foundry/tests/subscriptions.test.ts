import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { Effect, Schema } from "effect";
import { defineApplication } from "../src/application.js";
import { defineInboundRoute } from "../src/authoring.js";
import { defineAgentApplication, install } from "../src/capabilities.js";
import { composeAgent } from "../src/composition.js";
import { defineConnection } from "../src/connection.js";
import { discoverAgents } from "../src/discovery.js";
import { defineTransmission, defineTransmissionEvent } from "../src/integration.js";
import {
  composePlaybook,
  composedPlaybookRevision,
  definePlaybookAction,
  materializeComposedPlaybook,
} from "../src/playbook.js";
import { MemoryFoundryDataAdapter } from "../src/primitives.js";
import { FoundryRuntime } from "../src/runtime.js";
import { definePlaybookSubscription } from "../src/subscription.js";

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(here, "fixtures");
const agentsDir = resolve(rootDir, "agents");

test("an inbound playbook lazily provisions one or many subscribed agents", async () => {
  const ticketCreated = defineTransmissionEvent({ id: "ticket-created", direction: "inbound" });
  const triage = definePlaybookAction({ id: "triage" });
  const transmission = defineTransmission({
    id: "support",
    name: "Support",
    description: "Inbound support messages",
    events: [ticketCreated],
    inbound: {
      config: Schema.Struct({}),
      event: Schema.Struct({ type: Schema.String, text: Schema.String }),
      classify: () => Effect.succeed(ticketCreated),
    },
  });
  const connection = defineConnection({
    id: "listener",
    description: "Test provider listener",
    transmissions: [transmission],
    connect: (context) => Effect.gen(function* () {
      yield* context.ready();
      yield* Effect.never;
    }),
  });
  const support = defineAgentApplication({
    id: "support-app",
    description: "Support application",
    inbound: [transmission],
    connections: [connection],
  });
  const route = defineInboundRoute({
    id: "support-inbound",
    transmission,
    visibility: "workspace",
    enabled: true,
    config: {},
  });
  const composed = composePlaybook({
    name: "triage",
    transmission,
    match: { event: ticketCreated, routes: [route] },
    directives: [{
      action: triage,
      instruction: "Triage the support request.",
    }],
    applications: [support],
  });
  const playbook = materializeComposedPlaybook(composed, "triage", composedPlaybookRevision(composed));
  const [base] = await discoverAgents({ agentsDir });
  const notes = defineAgentApplication({ id: "notes", description: "What every agent of this kind starts with" });
  const definition = Object.freeze({
    ...base!.definition,
    components: composeAgent(support, notes),
    installations: [install(notes)],
  });
  const discovered = { ...base!, definition };
  const subscription = definePlaybookSubscription({
    id: "support-workforce",
    workspaceId: "workspace-1",
    playbook,
    targets: [
      {
        agent: definition,
        provisioning: { mode: "per-thread" },
        installations: [install(support)],
        context: { role: "lead" },
      },
      {
        agent: definition,
        provisioning: { mode: "per-thread" },
        installations: [install(support)],
        context: { role: "reviewer" },
      },
    ],
  });
  const data = new MemoryFoundryDataAdapter({ subscriptions: [subscription] });
  const runtime = new FoundryRuntime({
    rootDir,
    agents: [discovered],
    application: defineApplication({
      name: "Subscription test",
      data,
    }),
    config: { execution: { pollIntervalMs: 10, idlePollIntervalMs: 10 } },
  });

  assert.equal((await runtime.listAgentInstances()).length, 0);
  await runtime.putRoute(route);
  assert.deepEqual((await runtime.listRoutes()).map((item) => item.id), [route.id]);
  await runtime.start();
  try {
    const runs = await runtime.dispatchInbound({
      routeId: route.id,
      eventId: "event-1",
      threadKey: "thread-1",
      raw: { type: "ticket.created", text: "Help" },
    });
    assert.equal(runs.length, 2);
    const agents = await runtime.listAgentInstances();
    assert.equal(agents.length, 2);
    assert.deepEqual(
      agents.map((agent) => agent.context.role).sort(),
      ["lead", "reviewer"],
    );
    assert.ok(agents.every((agent) => agent.provisioningKey?.includes("thread-1")));
    assert.ok(agents.every((agent) => agent.installations.map(({ id }) => id).join() === "notes,support-app"));
    assert.ok(agents.every((agent) => agent.playbooks[0]?.id === playbook.id));

    const repeated = await runtime.dispatchInbound({
      routeId: route.id,
      eventId: "event-1",
      threadKey: "thread-1",
      raw: { type: "ticket.created", text: "Help" },
    });
    assert.deepEqual(repeated.map((run) => run.id), runs.map((run) => run.id));
    assert.equal((await runtime.listAgentInstances()).length, 2);

    // Another thread provisions its own pair, and wakes only them: the
    // subscription's playbook on thread-1's agents does not match for them.
    const otherThread = await runtime.dispatchInbound({
      routeId: route.id,
      eventId: "event-2",
      threadKey: "thread-2",
      raw: { type: "ticket.created", text: "Another ticket" },
    });
    assert.equal(otherThread.length, 2);
    const byId = new Map((await runtime.listAgentInstances()).map((agent) => [agent.id, agent]));
    assert.equal(byId.size, 4);
    assert.ok(otherThread.every((run) => byId.get(run.agentId!)?.provisioningKey?.includes("thread-2")),
      "thread-1's agents are not woken by thread-2's event");

    // An instance that holds the same playbook without the subscription having
    // provisioned it (here, created directly) still matches it.
    const direct = await runtime.createAgent(agents[0]!.definitionId, {
      context: { role: "direct" },
      installations: [install(support)],
      playbooks: [playbook],
    });
    const thirdThread = await runtime.dispatchInbound({
      routeId: route.id,
      eventId: "event-3",
      threadKey: "thread-3",
      raw: { type: "ticket.created", text: "A third ticket" },
    });
    assert.equal(thirdThread.length, 3);
    assert.ok(thirdThread.some((run) => run.agentId === direct.id), "the directly created instance wakes");
    assert.equal(thirdThread.filter((run) => run.agentId !== direct.id).length, 2, "and only thread-3's provisioned pair besides it");
    await runtime.configureAgent(direct.id, { playbooks: [] });

    await runtime.deletePlaybookSubscription(subscription.id);
    const firstPrincipalRuns = await runtime.dispatchInbound({
      routeId: route.id,
      eventId: "event-principal-1",
      threadKey: "provider-thread-a",
      conversationKey: "principal:owner",
      conversationScope: "agent",
      raw: { type: "ticket.created", text: "Continue from the first channel." },
    });
    const secondPrincipalRuns = await runtime.dispatchInbound({
      routeId: route.id,
      eventId: "event-principal-2",
      threadKey: "provider-thread-b",
      conversationKey: "principal:owner",
      conversationScope: "agent",
      raw: { type: "ticket.created", text: "Continue from another channel." },
    });
    // Deleted, the subscription no longer routes; its playbook stays on the
    // instances it made (a pair per thread, three threads).
    assert.equal(firstPrincipalRuns.length, 6);
    assert.deepEqual(
      firstPrincipalRuns.map((run) => run.conversationId).sort(),
      secondPrincipalRuns.map((run) => run.conversationId).sort(),
      "An explicit agent-scoped conversation key must join provider threads without merging agents.",
    );
    assert.ok(firstPrincipalRuns.every((run) => run.conversationId?.includes("principal%3Aowner")));

    await new Promise((resolveWait) => setTimeout(resolveWait, 25));
    assert.equal(runtime.listApplicationConnections()[0]?.status, "connected");
  } finally {
    await runtime.stop();
  }
});
