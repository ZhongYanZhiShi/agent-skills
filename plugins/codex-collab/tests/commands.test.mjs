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
