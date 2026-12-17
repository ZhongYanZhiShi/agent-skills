import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixture.mjs";

test("reject conflicting scopes and invalid options before CLI discovery", async (t) => {
  const { call, calls } = fixture(t);
  for (const [tool, args] of [
    ["codex-review", { cwd: ".", base: "main", commit: "abc" }],
    ["codex-review", { cwd: ".", uncommitted: "false" }],
    ["codex-review", { cwd: ".", config: {} }],
    ["codex-reply", { prompt: "x" }],
    ["codex-reply", { prompt: "x", threadId: "--last" }],
    ["codex", { prompt: " " }],
    ["codex", { prompt: "x", model: "a\0b" }],
    ["codex", { prompt: "x", images: [5] }],
    ["codex", { prompt: "x", sandbox: "invalid" }],
    ["codex", { prompt: "x", config: { approval_policy: "never" } }],
  ])
    assert.equal((await call(tool, args)).isError, true);
  assert.deepEqual(calls(), []);
});

for (const [scope, value, expected] of [
  ["uncommitted", true, "untracked"],
  ["base", "origin/dev", "origin/dev"],
  ["commit", "abc123", "abc123"],
]) {
  test("native and targeted review preserve " + scope, async (t) => {
    const { call, calls } = fixture(t);
    const args = { cwd: ".", [scope]: value };
    await call("codex-review", args);
    await call("codex-review", { ...args, prompt: "inspect races" });
    const [native, targeted] = calls().filter((c) => c.argv);
    assert.ok(native.argv.includes("review") && native.argv.includes("--" + scope));
    assert.equal(native.input, "");
    assert.ok(!targeted.argv.includes("review") && targeted.argv.includes("read-only"));
    assert.ok(targeted.input.includes(expected) && targeted.input.includes("inspect races"));
  });
}

test("terminal failure overrides partial output, retries can recover", async (t) => {
  const { call } = fixture(t);
  for (const prompt of ["fail", "crash", "empty"]) {
    const result = await call("codex", { prompt });
    assert.equal(result.isError, true);
    if (prompt === "fail") assert.match(result.structuredContent.error, /failure detail/);
  }
  assert.equal((await call("codex", { prompt: "retry" })).structuredContent.content, "message");
});

test("the calling agent supplies the fix in the first write call", async (t) => {
  const { request, call, calls } = fixture(t);
  const { tools } = await request("tools/list");
  for (const name of ["codex", "codex-reply"]) {
    const tool = tools.find((entry) => entry.name === name);
    assert.match(tool.description, /calling agent.*own the plan/i);
    assert.equal(tool.inputSchema.properties.allow_planning.default, false);
  }
  const prompt = "Cancel the previous search request.\nAdd a regression test.";
  const result = await call("codex", { prompt, sandbox: "workspace-write" });
  assert.ok(!result.isError);
  const commands = calls().filter((entry) => entry.argv);
  assert.equal(commands.length, 1);
  assert.ok(commands[0].argv.includes("workspace-write"));
  assert.match(commands[0].input, /Do not produce a plan/);
  assert.ok(commands[0].input.endsWith(prompt));
});

test("Codex planning requires per-turn opt-in and never grants write access", async (t) => {
  const { call, calls } = fixture(t);
  const prompt = "请 Codex 给出修复方案";
  const { structuredContent: { threadId } } = await call("codex", { prompt, allow_planning: true });
  await call("codex-reply", { threadId, prompt: "请提供证据" });
  await call("codex-reply", { threadId, prompt, allow_planning: true });
  await call("codex-reply", { threadId, prompt: "Apply the chosen fix", sandbox: "workspace-write" });
  const [plan, evidence, revised, fix] = calls().filter((entry) => entry.argv);
  for (const turn of [plan, revised]) {
    assert.equal(turn.input, prompt);
    assert.ok(turn.argv.includes("read-only"));
  }
  assert.match(evidence.input, /Do not produce a plan/);
  assert.ok(evidence.argv.includes("read-only"));
  assert.match(fix.input, /Do not produce a plan/);
  assert.ok(fix.argv.includes("workspace-write"));
});

test("invalid planning options and planning on review are rejected before launch", async (t) => {
  const { call, calls } = fixture(t);
  assert.equal((await call("codex", { prompt: "fix", allow_planning: "false" })).isError, true);
  assert.equal((await call("codex-review", { cwd: ".", allow_planning: true })).isError, true);
  assert.deepEqual(calls(), []);
});
