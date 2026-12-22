import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { bridge, connect } from "./client.mjs";
import { fixture } from "./fixture.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (file) => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));

test("Codex and Claude Code supply the Antigravity rule before tool selection", () => {
  const rule = fs.readFileSync(path.join(root, "rules/AGENTS.md"), "utf8").trim();
  for (const file of [".codex-plugin/plugin.json", ".claude-plugin/plugin.json"]) {
    const hooks = read(read(file).hooks).hooks;
    const [{ command }] = hooks.UserPromptSubmit[0].hooks;
    assert.equal(command, 'node "${CLAUDE_PLUGIN_ROOT}/hooks/delegation.mjs"');
    assert.deepEqual(hooks.PreToolUse, [{ matcher: ".*", hooks: [{ type: "command", command }] }]);
    assert.deepEqual(hooks.Stop, [{ hooks: [{ type: "command", command }] }]);
    const run = (worker) => execFileSync(process.execPath, [path.join(root, "hooks/delegation.mjs")], {
      input: JSON.stringify({ hook_event_name: "UserPromptSubmit", prompt: "修复搜索结果乱序的问题" }),
      encoding: "utf8",
      env: { ...process.env, CODEX_COLLAB_WORKER: worker },
    }).trim();
    assert.deepEqual(JSON.parse(run("")).hookSpecificOutput, {
      hookEventName: "UserPromptSubmit", additionalContext: rule,
    });
    assert.equal(run("1"), "");
  }
});

for (const [host, file] of [
  ["Codex", read(".codex-plugin/plugin.json").mcpServers],
  ["Claude Code", read(".claude-plugin/plugin.json").mcpServers],
  ["Antigravity", "mcp_config.json"],
]) {
  test(host + " manifest resolves to a working stdio bridge with three tools", async (t) => {
    const [server] = Object.values(read(file).mcpServers);
    assert.equal(server.command, "node");
    const cwd = path.resolve(root, server.cwd ?? ".");
    const script = path.resolve(cwd, server.args[0].replace(/\$\{(?:CLAUDE_)?PLUGIN_ROOT\}/, root));
    assert.equal(script, bridge);
    const client = connect(cwd, {}, script);
    t.after(() => client.close());
    const hello = await client.request("initialize", { protocolVersion: "2025-06-18" });
    assert.ok(hello.capabilities.tools);
    assert.equal(hello.instructions, fs.readFileSync(path.join(root, "rules/AGENTS.md"), "utf8").trim());
    assert.match(hello.instructions, /codex-delegate/);
    assert.match(hello.instructions, /workspace-write/);
    if (host === "Codex") {
      for (const key of ["CODEX_HOME", "CODEX_BIN", "CODEX_MCP_TIMEOUT_SEC", "CODEX_COLLAB_WORKER", "NO_PROXY", "no_proxy"]) {
        assert.ok(server.env_vars.includes(key));
      }
      assert.ok(server.tool_timeout_sec > 1200);
    }
    if (host === "Antigravity") {
      assert.ok(server.timeoutSeconds > 1200);
      assert.ok(server.tools.codex.eager && server.tools["codex-reply"].eager);
    }
    client.send({ method: "notifications/initialized" });
    const { tools } = await client.request("tools/list");
    assert.deepEqual(
      tools.map((tool) => tool.name),
      ["codex", "codex-reply", "codex-review"],
    );
  });
}

test("default review, prompt-only review and model overrides use distinct arguments", async (t) => {
  const { call, calls } = fixture(t);
  await call("codex-review", { cwd: "." });
  await call("codex-review", { cwd: ".", prompt: "check architecture", model: "chosen" });
  const [standard, custom] = calls().filter((x) => x.argv);
  assert.ok(standard.argv.includes("--uncommitted"));
  assert.ok(!standard.argv.includes("-m") && !standard.argv.includes("-c"));
  assert.ok(custom.argv.includes("review") && !custom.argv.includes("--uncommitted"));
  assert.equal(custom.argv[custom.argv.indexOf("-m") + 1], "chosen");
  assert.match(custom.input, /findings.*evidence.*no implementation plan/i);
  assert.ok(custom.input.endsWith("check architecture"));
  assert.ok([standard, custom].every((turn) => turn.worker === "1"));
});

test("config overrides encode TOML tables and reject unsupported values", async (t) => {
  const { call, calls } = fixture(t);
  assert.equal((await call("codex", { prompt: "check", config: { k: null } })).isError, true);
  assert.deepEqual(calls(), []);
  await call("codex", { prompt: "check", config: { features: { example: false } } });
  const { argv } = calls().find((c) => c.argv);
  assert.match(argv[argv.indexOf("-c") + 1], /features=\{ .*example.* = false \}/);
});
