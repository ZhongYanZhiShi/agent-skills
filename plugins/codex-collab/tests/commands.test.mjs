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
    ["codex-reply", { prompt: "x", threadId: "one", conversationId: "two" }],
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
    assert.match(targeted.input, /findings.*evidence.*no implementation plan/i);
  });
}

test("staged-only review preserves the custom scope without expanding to the working tree", async (t) => {
  const { call, calls, root } = fixture(t);
  const prompt = "Review only git diff --cached. If empty, stop.";
  const result = await call("codex-review", { cwd: root, prompt });
  assert.ok(!result.isError);
  const [review] = calls().filter((entry) => entry.argv);
  assert.equal(review.cwd, root);
  assert.ok(review.argv.includes("read-only") && review.argv.includes("review"));
  assert.ok(!review.argv.includes("--uncommitted"));
  assert.ok(review.input.endsWith(prompt));
});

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
  const { root, request, call, calls } = fixture(t);
  const { tools } = await request("tools/list");
  for (const name of ["codex", "codex-reply"]) {
    const tool = tools.find((entry) => entry.name === name);
    assert.match(tool.description, /calling agent.*own the plan/i);
    assert.equal(tool.inputSchema.properties.allow_planning.default, false);
    assert.ok(!tool.inputSchema.anyOf, "OpenCode needs a plain object for the tool signature");
  }
  const prompt = "Cancel the previous search request.\nAdd a regression test.";
  const result = await call("codex", { cwd: root, prompt, sandbox: "workspace-write" });
  assert.ok(!result.isError);
  const commands = calls().filter((entry) => entry.argv);
  assert.equal(commands.length, 1);
  assert.ok(commands[0].argv.includes("workspace-write"));
  assert.equal(commands[0].worker, "1");
  assert.match(commands[0].input, /Do not delegate/i);
  assert.match(commands[0].input, /Do not produce a plan/);
  assert.match(commands[0].input, /Run the requested checks/);
  assert.ok(commands[0].input.endsWith(prompt));
});

test("planning and writing require independent per-turn opt-ins", async (t) => {
  const { root, call, calls } = fixture(t);
  const prompt = "请 Codex 给出修复方案";
  const { structuredContent: { threadId } } = await call("codex", { cwd: root, prompt, allow_planning: true });
  await call("codex-reply", { threadId, prompt: "请提供证据" });
  await call("codex-reply", { threadId, prompt, allow_planning: true });
  await call("codex-reply", { threadId, prompt: "Apply the chosen fix", sandbox: "workspace-write" });
  await call("codex-reply", {
    threadId,
    prompt: "请插件里的 Codex 自行决定怎么修并实施",
    allow_planning: true,
    sandbox: "workspace-write",
  });
  await call("codex-reply", { threadId, prompt: "Summarize the result" });
  const [plan, evidence, revised, fix, both, next] = calls().filter((entry) => entry.argv);
  for (const turn of [plan, revised]) {
    assert.ok(turn.input.endsWith(prompt));
    assert.match(turn.input, /Do not delegate/i);
    assert.ok(turn.argv.includes("read-only"));
  }
  for (const turn of [plan, revised, both]) {
    assert.match(turn.input, /delegated planning to you for this turn only/);
    assert.doesNotMatch(turn.input, /Do not produce a plan/);
  }
  for (const turn of [evidence, next]) {
    assert.match(turn.input, /Do not produce a plan/);
    assert.doesNotMatch(turn.input, /delegated planning/);
    assert.ok(turn.argv.includes("read-only"));
  }
  assert.match(fix.input, /Do not produce a plan/);
  assert.ok(fix.argv.includes("workspace-write"));
  assert.ok(both.argv.includes("workspace-write"));
  assert.ok([plan, evidence, revised, fix, both, next].every((turn) => turn.worker === "1"));
});

test("writes never fall back to the bridge launch directory", async (t) => {
  const { call, calls } = fixture(t);
  const write = { prompt: "Apply the fix", sandbox: "workspace-write" };
  for (const sandbox of ["workspace-write", "danger-full-access"]) {
    const result = await call("codex", { ...write, sandbox });
    assert.ok(result.isError);
    assert.match(result.content[0].text, /cwd/);
  }
  assert.ok((await call("codex-reply", { ...write, threadId: "unknown" })).isError);
  assert.deepEqual(calls(), []);
  const { structuredContent: { threadId } } = await call("codex", { prompt: "Read only" });
  assert.ok((await call("codex-reply", { ...write, threadId })).isError);
  assert.equal(calls().filter((turn) => turn.argv).length, 1);
});

test("a worker cannot delegate a second time, even through a direct MCP call", async (t) => {
  const { request, call, calls, root } = fixture(t, { CODEX_COLLAB_WORKER: "1" });
  const init = await request("initialize", { protocolVersion: "2025-06-18" });
  assert.ok(!init.instructions);
  assert.deepEqual((await request("tools/list")).tools, []);
  const result = await call("codex", { cwd: root, prompt: "Implement", sandbox: "workspace-write" });
  assert.ok(result.isError);
  assert.match(result.content[0].text, /worker/i);
  assert.deepEqual(calls(), []);
});

test("invalid planning options and planning on review are rejected before launch", async (t) => {
  const { call, calls } = fixture(t);
  assert.equal((await call("codex", { prompt: "fix", allow_planning: "false" })).isError, true);
  assert.equal((await call("codex-review", { cwd: ".", allow_planning: true })).isError, true);
  assert.deepEqual(calls(), []);
});
