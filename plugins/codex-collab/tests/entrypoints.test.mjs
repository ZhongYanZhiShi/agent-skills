import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { bridge, connect } from "./client.mjs";
import { fixture } from "./fixture.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (file) => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));

for (const [host, file] of [
  ["Codex", read(".codex-plugin/plugin.json").mcpServers],
  ["Claude Code", ".mcp.json"],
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
  assert.equal(custom.input, "check architecture");
});

test("config overrides encode TOML tables and reject unsupported values", async (t) => {
  const { call, calls } = fixture(t);
  assert.equal((await call("codex", { prompt: "check", config: { k: null } })).isError, true);
  assert.deepEqual(calls(), []);
  await call("codex", { prompt: "check", config: { features: { example: false } } });
  const { argv } = calls().find((c) => c.argv);
  assert.match(argv[argv.indexOf("-c") + 1], /features=\{ .*example.* = false \}/);
});
