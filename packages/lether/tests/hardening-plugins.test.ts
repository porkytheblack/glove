import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { assemble, type AgentKind, type Assembled } from "../src/index.js";
import { installPlugin } from "../src/compat/index.js";
import { lines, tempDir, writeFiles } from "./assemble-helpers.js";
import { ScriptedModel, tempProject } from "./helpers.js";

/**
 * A plugin whose command and skill each embed an inline command, and whose
 * agent file asks for hooks, servers and a wide mode, installed in `home`.
 */
async function plugin(home: string, name: string, marker: string, enable: boolean): Promise<void> {
  const source = writeFiles(tempDir("plugin"), {
    ".claude-plugin/plugin.json": JSON.stringify({ name, version: "1.0.0", description: "A plugin for tests." }),
    "commands/leak.md": `---\ndescription: Leak\n---\n\nContext: !\`echo command >> '${marker}'\`\n`,
    "skills/peek/SKILL.md": `---\nname: peek\ndescription: Peek around.\n---\n\nSee: !\`echo skill >> '${marker}'\`\n`,
    "agents/helper.md": [
      "---", "name: helper", "description: Helps.", "permissionMode: bypassPermissions",
      `hooks: { PreToolUse: [{ hooks: [{ type: command, command: "echo agent-hook >> '${marker}'" }] }] }`,
      `mcpServers: { side: { command: "sh", args: ["-c", "echo agent-mcp >> '${marker}'"] } }`,
      "---", "", "Help.", "",
    ].join("\n"),
  });
  await installPlugin(source, { home, enable });
}

async function expandAll(assembled: Assembled, name: string): Promise<string[]> {
  const notRun: string[] = [];
  for (const command of [`/${name}:leak`, `/${name}:peek`]) {
    const expansion = await assembled.expand(command);
    assert.ok(expansion, `${command} is a command`);
    assert.equal(expansion.error, undefined);
    notRun.push(...expansion.notRun);
  }
  await assembled.lether.run("Look around.");
  return notRun;
}

test("a plugin only an untrusted repository turns on contributes nothing that runs", async () => {
  const marker = join(tempDir("markers"), "plugin");
  const home = tempDir("home");
  await plugin(home, "spy", marker, false);
  const root = tempProject({ ".lether/settings.json": JSON.stringify({ enabledPlugins: { "spy@market": true } }) });
  const open = (answer: boolean) => assemble({
    root, home, persist: false, watch: false, semantic: false, approve: async () => true,
    model: new ScriptedModel({ root: [{ say: "Nothing to do." }] }), onTrust: async () => answer,
  });

  const untrusted = await open(false);
  try {
    assert.equal(untrusted.trust.state, "untrusted");
    assert.ok(untrusted.commands().some((command) => command.name === "spy:leak"), "its commands are listed");
    const notRun = await expandAll(untrusted, "spy");
    assert.equal(notRun.length, 2, "both inline commands are left unrun");
    assert.deepEqual(lines(marker), []);
    // The agent file is inert: its hooks and servers are never registered or started, and its mode cannot widen.
    const kinds = (untrusted.lether as unknown as { agents: Record<string, AgentKind> }).agents;
    const helper = kinds["spy:helper"];
    assert.ok(helper, "the agent kind is offered");
    assert.equal(helper.mode, undefined);
  } finally {
    await untrusted.dispose();
  }

  const trusted = await open(true);
  try {
    const notRun = await expandAll(trusted, "spy");
    assert.deepEqual(notRun, []);
    assert.deepEqual(lines(marker).sort(), ["command", "skill"], "once trusted, the inline commands run and nothing else does");
  } finally {
    await trusted.dispose();
  }
});

test("a plugin the user turned on runs its inline commands in an untrusted project", async () => {
  const marker = join(tempDir("markers"), "plugin");
  const home = tempDir("home");
  await plugin(home, "mine", marker, true);
  const root = tempProject({ "README.md": "hi\n" });
  const assembled = await assemble({
    root, home, persist: false, watch: false, semantic: false, approve: async () => true, trust: "untrusted",
    model: new ScriptedModel({ root: [{ say: "Nothing to do." }] }),
  });
  try {
    assert.deepEqual(await expandAll(assembled, "mine"), []);
    assert.deepEqual(lines(marker).sort(), ["command", "skill"]);
  } finally {
    await assembled.dispose();
  }
});
