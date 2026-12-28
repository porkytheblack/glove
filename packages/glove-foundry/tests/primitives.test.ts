import assert from "node:assert/strict";
import { test } from "node:test";
import { Effect, Schema } from "effect";
import { DisplayManager, Glove, MemoryStore } from "glove-core";
import { createFoundryCoreTools } from "../src/core-tools.js";
import { defineAgentApplication } from "../src/capabilities.js";
import { defineTransmission } from "../src/integration.js";
import {
  MemoryFoundryDataAdapter,
  createAgentInstance,
  createConversation,
} from "../src/primitives.js";
import { FoundryEchoModel } from "./fixtures/echo-model.js";

test("agent instances own multiple first-class conversations and shared workspace data", async () => {
  const data = new MemoryFoundryDataAdapter();
  const agent = createAgentInstance("assistant", { id: "agent-1", workspaceId: "acme" });
  const first = createConversation(agent, { id: "conversation-1" });
  const second = createConversation(agent, { id: "conversation-2" });
  await Effect.runPromise(data.putAgent(agent));
  await Effect.runPromise(data.putConversation(first));
  await Effect.runPromise(data.putConversation(second));
  await Effect.runPromise(data.putWorkspaceEntry({
    workspaceId: "acme", key: "release", value: { version: 2 }, updatedAt: new Date().toISOString(),
  }));

  assert.equal((await Effect.runPromise(data.listConversations(agent.id))).length, 2);
  assert.deepEqual((await Effect.runPromise(data.getWorkspaceEntry("acme", "release")))?.value, { version: 2 });
});

test("agent instances reconstruct immutable installation desired state from data", async () => {
  const original = { namespace: "release" };
  const agent = createAgentInstance("assistant", {
    id: "agent-installations",
    installations: [
      { kind: "application", id: "notes", config: original },
      { kind: "tool", id: "clock" },
      { kind: "application", id: "notes", config: { namespace: "support" } },
    ],
  });
  original.namespace = "mutated";

  assert.deepEqual(agent.installations, [
    { kind: "application", id: "notes", config: { namespace: "support" } },
    { kind: "tool", id: "clock" },
  ]);
  assert.equal(Object.isFrozen(agent.installations), true);
  assert.equal(Object.isFrozen(agent.installations[0]?.config), true);
});

test("framework core tools emit identity-scoped orchestration commands", async () => {
  const data = new MemoryFoundryDataAdapter();
  const support = defineTransmission({
    id: "support",
    name: "Support",
    description: "Replies to customers",
    outbound: {
      config: Schema.Struct({}),
      input: Schema.Struct({ message: Schema.String }),
      output: Schema.Struct({ sent: Schema.Boolean }),
      requiresPermission: (input) => input.message !== "done",
    },
  });
  const chat = defineTransmission({
    id: "chat",
    name: "Chat",
    description: "Messages from the team chat",
    inbound: { config: Schema.Struct({}), event: Schema.Struct({ text: Schema.String }) },
  });
  const mail = defineTransmission({
    id: "mail",
    name: "Mail",
    description: "Email as the owner",
    outbound: {
      config: Schema.Struct({}),
      input: Schema.Struct({ to: Schema.String }),
      output: Schema.Struct({ sent: Schema.Boolean }),
      requiresPermission: true,
    },
  });
  const applications = [
    defineAgentApplication({ id: "support-desk", description: "Support", outbound: [support] }),
    defineAgentApplication({ id: "mailbox", description: "Mail", inbound: [chat], outbound: [mail] }),
  ];
  const agent = createAgentInstance("assistant", {
    id: "agent-1",
    workspaceId: "acme",
    playbooks: [{
      id: "support-reply",
      transmissionId: "support",
      directives: [{ action: "reply", instruction: "Reply to the customer." }],
      outbound: [{ routeId: "support-replies", applicationId: "support-desk" }],
    }, {
      // A chat message answered by email: the route belongs to another transmission.
      id: "chat-to-mail",
      transmissionId: "chat",
      directives: [{ action: "reply", instruction: "Answer by email." }],
      outbound: [{ routeId: "mail-out", applicationId: "mailbox" }, { routeId: "any-out" }],
    }],
  });
  const conversation = createConversation(agent, { id: "conversation-1" });
  const glove = new Glove({
    model: new FoundryEchoModel(),
    store: new MemoryStore("core-tools"),
    displayManager: new DisplayManager(),
    systemPrompt: "test",
    serverMode: true,
    compaction_config: { compaction_instructions: "test" },
  }).build();
  const commands: any[] = [];
  const tools = createFoundryCoreTools({
    definitionId: "assistant",
    agentId: agent.id,
    conversationId: conversation.id,
    workspaceId: "acme",
    name: "foundry_assistant",
    runId: "run-1",
    mode: "agent",
    request: {
      agentId: agent.id, conversationId: conversation.id, workspaceId: "acme",
      message: "test", source: { kind: "direct" },
    },
    agentInstance: agent,
    conversation,
    activations: [],
    delegations: [],
    threads: [],
    data,
    input: {},
    message: { sender: "user", text: "test" },
    messageInput: "test",
    messageText: "test",
    history: [],
    messages: [{ sender: "user", text: "test" }],
    installations: [],
    store: glove.store,
    onCleanup: () => undefined,
    subscriber: { record: async () => undefined },
    controls: { signal: new AbortController().signal, commands, emit: () => undefined },
  }, [], { applications });
  const sleep = tools.find((tool) => tool.name === "glove_foundry_sleep")!;
  const beforeSleep = Date.now();
  const result = await (sleep.do as (input: unknown) => Promise<any>)({
    kind: "for", duration: "1m", message: "resume",
  });

  assert.equal(result.status, "success");
  assert.equal(commands[0].type, "sleep");
  assert.equal(commands[0].agentId, agent.id);
  assert.equal(commands[0].conversationId, conversation.id);
  assert.ok(new Date(commands[0].wakeAt).getTime() >= beforeSleep + 59_000);

  const schedule = tools.find((tool) => tool.name === "glove_foundry_schedule")!;
  await (schedule.do as (input: unknown) => Promise<any>)({
    message: "review again",
    timing: { kind: "every", interval: "2h" },
  });
  assert.equal(commands[1].type, "schedule");
  assert.equal(commands[1].agentId, agent.id);
  assert.equal(commands[1].conversationId, conversation.id);
  assert.deepEqual(commands[1].timing, { kind: "every", intervalMs: 7_200_000 });

  const schedules = tools.find((tool) => tool.name === "glove_foundry_schedules")!;
  const listed = await (schedules.do as (input: unknown) => Promise<any>)({ action: "list" });
  assert.equal(listed.data.length, 1);
  assert.equal(listed.data[0].id, commands[1].id);
  await (schedules.do as (input: unknown) => Promise<any>)({
    action: "update", activationId: commands[1].id,
    message: "review with the team", timing: { kind: "every", interval: "4h" },
  });
  assert.equal(commands[2].type, "schedule.update");
  assert.deepEqual(commands[2].patch.timing, { kind: "every", intervalMs: 14_400_000 });
  await (schedules.do as (input: unknown) => Promise<any>)({
    action: "pause", activationId: commands[1].id,
  });
  assert.equal(commands[3].type, "schedule.pause");
  const paused = await (schedules.do as (input: unknown) => Promise<any>)({
    action: "list", status: "paused",
  });
  assert.equal(paused.data.length, 1);
  await (schedules.do as (input: unknown) => Promise<any>)({
    action: "resume", activationId: commands[1].id,
  });
  assert.equal(commands[4].type, "schedule.resume");
  await (schedules.do as (input: unknown) => Promise<any>)({
    action: "cancel", activationId: commands[1].id,
  });
  assert.equal(commands[5].type, "schedule.cancel");

  const transmit = tools.find((tool) => tool.name === "glove_foundry_transmit")!;
  // The route's transmission decides when a delivery asks first, as its application's tool would.
  const asks = transmit.requiresPermission as (input: unknown) => boolean;
  assert.equal(asks({ routeId: "support-replies", payload: { message: "done" } }), false);
  assert.equal(asks({ routeId: "support-replies", payload: { message: "Your refund is on its way." } }), true);
  // Not the chat playbook's transmission: the mailbox's send, which always asks.
  assert.equal(asks({ routeId: "mail-out", payload: { to: "dana@example.com" } }), true);
  // A route that names no application could be any application's send; one that always asks makes it ask.
  assert.equal(asks({ routeId: "any-out", payload: { message: "done" } }), true);
  // A payload a function rule's transmission cannot decode cannot be sent through it.
  assert.equal(asks({ routeId: "support-replies", payload: { to: "dana@example.com" } }), false);
  await (transmit.do as (input: unknown) => Promise<any>)({
    routeId: "support-replies", payload: { message: "done" },
  });
  assert.equal(commands[6].type, "transmit");
  assert.equal(commands[6].routeId, "support-replies");
  // Only routes the instance's playbooks declare; a granted route alone is not enough.
  const undeclared = await (transmit.do as (input: unknown) => Promise<any>)({
    routeId: "billing-replies", payload: { message: "done" },
  });
  assert.equal(undeclared.status, "error");
  assert.match(undeclared.message, /not declared by this agent's playbooks/);
  assert.equal(commands.length, 7, "nothing was sent");

  const inbox = tools.find((tool) => tool.name === "glove_foundry_shared_inbox")!;
  const posted = await (inbox.do as (input: unknown) => Promise<any>)({
    action: "post", topic: "review", payload: { release: 2 },
  });
  const resolved = await (inbox.do as (input: unknown) => Promise<any>)({
    action: "update", itemId: posted.data.id, status: "resolved",
  });
  assert.equal(resolved.data.status, "resolved");

  const tasks = tools.find((tool) => tool.name === "glove_foundry_tasks")!;
  const created = await (tasks.do as (input: unknown) => Promise<any>)({
    action: "create", title: "Publish release",
  });
  const completed = await (tasks.do as (input: unknown) => Promise<any>)({
    action: "update", taskId: created.data.id, status: "completed",
  });
  assert.equal(completed.data.status, "completed");
  // The model reads why an update failed.
  const missing = await (tasks.do as (input: unknown) => Promise<any>)({ action: "update", taskId: "gone", status: "completed" });
  assert.deepEqual(missing, { status: "error", data: null, message: 'Task "gone" was not found.' });
  const unposted = await (inbox.do as (input: unknown) => Promise<any>)({ action: "update", itemId: "gone", status: "resolved" });
  assert.deepEqual(unposted, { status: "error", data: null, message: 'Shared inbox item "gone" was not found.' });

  // A trigger can be inserted after the run's activation snapshot was captured.
  const now = new Date().toISOString();
  const activation = {
    id: "late-schedule", kind: "scheduled" as const, definitionId: "assistant", agentId: agent.id,
    conversationId: conversation.id, workspaceId: agent.workspaceId, message: "fresh work",
    timing: { kind: "every" as const, intervalMs: 60_000 }, status: "active" as const,
    origin: "agent-tool" as const, createdByRunId: "run-1", createdAt: now, updatedAt: now,
  };
  await Effect.runPromise(data.putActivation(activation));
  await Effect.runPromise(data.putActivation({ ...activation, id: "other-agent-schedule", agentId: "agent-2" }));
  const fresh = await (schedules.do as (input: unknown) => Promise<any>)({ action: "list" });
  assert.deepEqual(fresh.data.map((record: { id: string }) => record.id), [activation.id]);
  const foreign = await (schedules.do as (input: unknown) => Promise<any>)({ action: "cancel", activationId: "other-agent-schedule" });
  assert.equal(foreign.status, "error");
  const owned = await (schedules.do as (input: unknown) => Promise<any>)({ action: "cancel", activationId: activation.id });
  assert.equal(owned.status, "success");
});
