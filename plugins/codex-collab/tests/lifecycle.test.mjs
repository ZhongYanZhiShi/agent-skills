import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createEventParser } from "../scripts/event-parser.mjs";
import { execute } from "../scripts/process-runner.mjs";
import { fixture } from "./fixture.mjs";

async function until(predicate) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const result = predicate();
    if (result) return result;
    await sleep(20);
  }
  assert.fail("Timed out waiting for " + predicate);
}

function exited(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return err.code === "ESRCH";
  }
}

function start(client, prompt, id = 0) {
  client.send({ method: "tools/call", id, params: { name: "codex", arguments: { prompt } } });
}

test("cancel one request and its descendants without cancelling the next request", async (t) => {
  const client = fixture(t);
  start(client, "tree");
  const { descendant } = await until(() => client.calls().find((x) => x.descendant));
  const { pid, argv } = client.calls().find((x) => x.argv);
  const next = client.call("codex", { prompt: "retry" });
  client.send({ method: "notifications/cancelled", params: { requestId: 0 } });
  assert.equal((await next).structuredContent.content, "message");
  await until(() => exited(pid) && exited(descendant));
  await until(() => !fs.existsSync(path.dirname(argv[argv.indexOf("-o") + 1])));
});

test("timeout stops the command and reports an error", async (t) => {
  const client = fixture(t, { CODEX_MCP_TIMEOUT_SEC: "1" });
  const result = await client.call("codex", { prompt: "wait" });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /timed out after 1s/);
  await until(() => exited(client.calls().find((x) => x.argv).pid));
});

test("disconnect stops in-flight work", async (t) => {
  const client = fixture(t);
  start(client, "wait");
  const { pid } = await until(() => client.calls().find((x) => x.argv));
  await client.close();
  await until(() => exited(pid));
});

test("ping and cancellation during CLI discovery prevent task launch", async (t) => {
  const client = fixture(t, { PROBE_DELAY: "2000" });
  start(client, "wait", "slow");
  await until(() => client.calls().some((x) => x.probe));
  assert.deepEqual(await client.request("ping"), {});
  client.send({ method: "notifications/cancelled", params: { requestId: "slow" } });
  await client.close();
  assert.equal(client.calls().filter((c) => c.argv).length, 0);
});

test("resume keeps project and model, resets write access and honors explicit overrides", async (t) => {
  const { root, call, calls } = fixture(t);
  const project = path.join(root, "project");
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, "image.png"), "");
  const {
    structuredContent: { threadId },
  } = await call("codex", {
    cwd: "project",
    prompt: "start",
    model: "local-model",
    reasoning_effort: "high",
    sandbox: "workspace-write",
  });
  await call("codex-reply", { threadId, prompt: "check", images: ["image.png"] });
  await call("codex-reply", { threadId, prompt: "fail", cwd: ".", model: "failed-model" });
  await call("codex-reply", { threadId, prompt: "again" });
  await call("codex-reply", {
    conversationId: threadId,
    prompt: "update",
    cwd: ".",
    model: "next",
    sandbox: "workspace-write",
  });
  const [, resume, , again, update] = calls().filter((x) => x.argv);
  assert.equal(calls().filter((x) => x.probe).length, 1);
  for (const { cwd, argv } of [resume, again]) {
    assert.equal(cwd, project);
    assert.ok(argv.includes("read-only") && argv.includes("local-model"));
    assert.ok(argv.some((arg) => arg.includes("model_reasoning_effort") && arg.includes("high")));
  }
  assert.ok(resume.argv.includes(path.join(project, "image.png")));
  assert.equal(update.cwd, root);
  assert.ok(update.argv.includes("next") && update.argv.includes("workspace-write"));
});

test("streaming handles split records, oversized lines, bounded diagnostics and EOF", () => {
  const parser = createEventParser();
  parser.stdout("x".repeat(5 * 1024 * 1024));
  parser.stdout('\n{"type":"thread.star');
  parser.stdout('ted","thread_id":"t"}\r\n{"type":"turn.failed"}');
  parser.stderr("a".repeat(100000) + "reason");
  const result = parser.result(0, "partial");
  assert.equal(result.structuredContent.threadId, "t");
  assert.ok(result.isError && result.structuredContent.error.length < 17000);
  assert.match(result.structuredContent.error, /reason/);
});

test("incomplete progress is not a final answer", () => {
  const parser = createEventParser();
  parser.stdout('{"type":"item.completed","item":{"type":"agent_message","text":"working"}}\n');
  assert.equal(parser.result(0, "").isError, true);
});

test("synchronous spawn failure reports the original error", async () => {
  await assert.rejects(execute(process.execPath, ["a\0b"], { timeout: 1000 }), /null bytes/);
});
