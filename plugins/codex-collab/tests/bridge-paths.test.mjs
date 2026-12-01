import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const bridge = fileURLToPath(new URL("../scripts/codex_mcp_bridge.mjs", import.meta.url));
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "codex-bridge-")));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const project = path.join(root, "sample project");
fs.mkdirSync(project);
const red = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
const blue = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC";
fs.writeFileSync(path.join(root, "screen.png"), Buffer.from(red, "base64"));
fs.writeFileSync(path.join(project, "screen.png"), Buffer.from(blue, "base64"));

const recorder = path.join(root, "record.cjs");
fs.writeFileSync(recorder, `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.BRIDGE_CALL_LOG, JSON.stringify({ cwd: process.cwd(), args }) + "\\n");
const index = args.indexOf("-i");
if (index >= 0) fs.writeFileSync(args[args.indexOf("-o") + 1], fs.readFileSync(args[index + 1], "base64"));
`, { mode: 0o755 });
let codexBin = recorder;
if (process.platform === "win32") {
  codexBin = path.join(root, "codex.cmd");
  fs.writeFileSync(codexBin, `@echo off\r\n"${process.execPath}" "%~dp0record.cjs" %*\r\n`);
}

function callTool(name, args) {
  const log = path.join(root, randomUUID());
  fs.writeFileSync(log, "");
  // Each call starts with an empty CLI resolution cache so an accidental --version is observable.
  const run = spawnSync(process.execPath, [bridge], {
    cwd: root,
    env: { ...process.env, CODEX_BIN: codexBin, BRIDGE_CALL_LOG: log },
    input: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) + "\n",
    encoding: "utf8",
    timeout: 10000,
  });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  const { result } = JSON.parse(run.stdout);
  const calls = fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line));
  return { result, calls };
}

for (const name of ["codex", "codex-reply", "codex-review"]) {
  const args = name === "codex-review" ? { uncommitted: true } : { prompt: "Inspect the image" };
  if (name === "codex-reply") args.threadId = "fixture-thread";

  if (name !== "codex-review") {
    for (const cwd of [undefined, "sample project"]) {
      test(`${name} reads the image from ${cwd ?? "the launch directory"}`, () => {
        const { result, calls } = callTool(name, { ...args, cwd, images: ["screen.png"] });
        assert.ok(!result.isError, result.content[0].text);
        assert.equal(result.structuredContent.content, cwd ? blue : red);
        const directory = cwd ? project : root;
        const command = calls.find(call => call.args[0] === "exec");
        assert.equal(command.cwd, directory);
        const image = command.args.indexOf("-i");
        assert.ok(image >= 0);
        assert.equal(command.args[image + 1], path.join(directory, "screen.png"));
        if (name === "codex") {
          const cd = command.args.indexOf("-C");
          if (cd >= 0) assert.equal(command.args[cd + 1], directory);
        }
      });
    }
  }

  for (const [cwd, reason] of [["missing", /ENOENT|no such/i], ["screen.png", /not a directory|ENOTDIR/i]]) {
    test(`${name} rejects cwd ${cwd} before probing Codex`, () => {
      const input = { ...args, cwd };
      if (name !== "codex-review") input.images = ["missing-image.png"];
      const { result, calls } = callTool(name, input);
      assert.deepEqual(calls, []);
      assert.equal(result.isError, true);
      const message = result.content[0].text;
      assert.ok(message.includes(path.join(root, cwd)), message);
      assert.match(message, reason);
    });
  }
}

test("a launch-directory image cannot satisfy a project-relative lookup", () => {
  fs.writeFileSync(path.join(root, "launch-only.png"), Buffer.from(red, "base64"));
  const { result, calls } = callTool("codex", {
    prompt: "Inspect the image", cwd: "sample project", images: ["launch-only.png"],
  });
  assert.equal(result.isError, true);
  const message = result.content[0].text;
  assert.ok(message.includes(path.join(project, "launch-only.png")), message);
  assert.ok(calls.every(call => call.args[0] !== "exec"));
});

test("review runs in the explicitly selected project", () => {
  const { result, calls } = callTool("codex-review", { cwd: "sample project", uncommitted: true });
  assert.ok(!result.isError, result.content[0].text);
  const review = calls.find(call => call.args[0] === "exec" && call.args[1] === "review");
  assert.equal(review.cwd, project);
});

test("review requires cwd before probing Codex", () => {
  const { result, calls } = callTool("codex-review", {});
  assert.deepEqual(calls, []);
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /missing.*cwd|required.*cwd/i);
});
