import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { bridge } from "./client.mjs";

// Run as a host even when a worker is running the test suite.
delete process.env.CODEX_COLLAB_WORKER;
const { hostInstructions } = await import("../scripts/host-instructions.mjs");

test("Pi exposes the bridge and supplies the active project only for new calls", async () => {
  const { default: activate } = await import("../pi.ts");
  const handlers = {};
  const servers = new Map();
  activate({
    on: (name, handler) => { handlers[name] = handler; },
    registerMcpServer: (name, server) => servers.set(name, server),
  });
  assert.equal(servers.get("codex-collab").exposure, "direct");
  assert.deepEqual(servers.get("codex-collab").args, [bridge]);
  const options = { cwd: process.cwd(), sections: {}, promptGuidelines: [] };
  handlers.before_agent_start({ systemPromptOptions: options });
  assert.equal(options.sections.codex_collab, hostInstructions);
  const toolName = "mcp__codex_collab__codex";
  const input = { sandbox: "workspace-write" };
  handlers.tool_call({ toolName, input }, options);
  assert.equal(input.cwd, options.cwd);
  input.cwd = "subproject";
  handlers.tool_call({ toolName, input }, options);
  assert.equal(input.cwd, "subproject");
  const reply = { threadId: "existing" };
  handlers.tool_call({ toolName: toolName + "_reply", input: reply }, options);
  assert.ok(!Object.hasOwn(reply, "cwd"));
  const write = { toolName: "write", input: { path: "sum.js" } };
  const prompt = "你自己改，不用插件。修复加法";
  for (const [source, text, blocked] of [
    ["interactive", prompt, false],
    ["interactive", "接着改", true],
    ["extension", prompt, true],
    ["rpc", prompt, false],
  ]) {
    handlers.input({ source, text });
    handlers.before_agent_start({ messageType: "user", prompt: text, systemPromptOptions: options });
    assert.equal(Boolean(handlers.tool_call(write, options)?.block), blocked);
  }
  handlers.agent_settled();
  assert.ok(handlers.tool_call(write, options).block);
});

test("OpenCode guides direct tool choice and uses the session's active project", async (t) => {
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name !== "@opencode/plugin") return next(name, context);
      return { url: "data:text/javascript,export const Plugin={define:x=>x}", shortCircuit: true };
    },
  });
  t.after(() => hooks.deregister());
  const { default: plugin } = await import("../index.ts");
  const handlers = {};
  const hook = (name, handler) => { handlers[name] = handler; };
  const skills = new Map();
  const servers = new Map();
  const ctx = {
    session: { hook, get: () => ({ location: { directory: process.cwd() } }) },
    tool: { hook },
    skill: { transform: (edit) => edit({ get: (id) => skills.get(id), add: (s) => skills.set(s.id, s) }) },
    mcp: { transform: (edit) => edit(servers) },
  };
  await plugin.setup(ctx);
  assert.deepEqual([...skills.keys()], ["codex-delegate", "codex-review"]);
  assert.deepEqual(servers.get(plugin.id).command, ["node", bridge]);
  assert.equal(servers.get(plugin.id).codemode, false);
  const tool = "codex-collab_codex";
  const begin = (sessionID, text) => {
    const event = { sessionID, prompt: { text }, metadata: { other: 1 } };
    handlers.prompt(event);
    assert.equal(event.metadata.other, 1);
    const tools = { edit: {}, write: {}, shell: {}, read: {}, [tool]: {} };
    const messages = [{ role: "user", metadata: event.metadata }, { role: "assistant" }];
    const system = [];
    handlers.context({ sessionID, system, tools, messages });
    if (tools[tool] && !tools.edit) {
      assert.ok(system[0].text.includes(hostInstructions));
      assert.ok(system[0].text.includes(tool));
    }
    return tools;
  };
  const shell = (sessionID) => handlers["execute.before"]({
    sessionID, tool: "shell", input: { command: "echo bad > sum.js" },
  });
  assert.ok(begin("one", "[宿主直改] 修改加法").edit);
  assert.deepEqual(Object.keys(begin("two", "修改加法")), ["shell", "read", tool]);
  await shell("one");
  await assert.rejects(shell("two"), /Codex Collab blocked/);
  begin("one", "继续修复");
  await assert.rejects(shell("one"), /Codex Collab blocked/);
  await assert.rejects(handlers["execute.before"]({ tool: "write", input: {} }), /blocked/);
  const input = {};
  await handlers["execute.before"]({ tool, input });
  assert.equal(input.cwd, process.cwd());
  input.cwd = "subproject";
  await handlers["execute.before"]({ tool, input });
  assert.equal(input.cwd, "subproject");
  servers.set(plugin.id, { disabled: true });
  await plugin.setup(ctx);
  assert.deepEqual(servers.get(plugin.id), { disabled: true });
});
