import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { blocksHostTool, readOnlyCommand, requestsDirectEdits } from "../scripts/write-guard.mjs";

const script = fileURLToPath(new URL("../hooks/delegation.mjs", import.meta.url));
function hook(data, args = [], worker = "") {
  const output = execFileSync(process.execPath, [script, ...args], {
    env: { ...process.env, CODEX_COLLAB_WORKER: worker },
    input: typeof data === "string" ? data : JSON.stringify(data),
    encoding: "utf8",
  });
  return output && JSON.parse(output);
}

test("only an explicit user directive at the start of a message opts out", () => {
  for (const text of ["你自己改，不用插件。", "请由宿主直接修改，修复求和", "不用插件，你自己改",
    "本轮请你亲自修复", "[宿主直改] 修改 sum.js", "[host-edit] Fix the test"]) {
    assert.equal(requestsDirectEdits(text), true, text);
  }
  for (const text of ["修复这个问题", "让插件自己改", "不要你自己改", "你自己改可以吗？", "你自己改，行吗？",
    "请解释“你自己改，不用插件”", "如果说 [host-edit] 会怎样", "> 你自己改", "请你自己出方案",
    "先分析\n[宿主直改] 修改", "你自己修改时才跳过委派", undefined]) {
    assert.equal(requestsDirectEdits(text), false, text);
  }
});

test("host inspection stays available but shell writes and arbitrary programs do not", () => {
  for (const command of [
    "pwd", "ls -la", "cat 'a b.js'", "rg -n 'add|sum' src | head -20",
    "git -C '/tmp/sample project' diff --cached --stat", "git status --short && git diff --check",
    "sed -n '1,45p' sum.js", "git branch --show-current",
  ]) assert.equal(readOnlyCommand(command), true, command);
  for (const command of [
    "", "cat path > copy", "cat path|tee copy", "sed -i s/a/b/ sum.js", "sed -n '1w out' file",
    "cat file; echo bad >>file", "cat file && touch new", "cat file\nrm file", "cat $(touch file)",
    "rg --pre=script text", "git diff --output=out", "git -c a.b=c status", "git restore file", "git clean -f",
    "npm test", "node -e 'process.exit()'", "python script.py", "bash -c 'cat sum.js'", "codex exec -",
  ]) assert.equal(readOnlyCommand(command), false, command);
});

test("Git queries used by review, commit and audit skills remain read-only through PreToolUse", () => {
  const check = (command) => hook({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } });
  for (const command of [
    "git rev-parse --abbrev-ref refs/remotes/origin/HEAD", "git merge-base HEAD origin/main",
    "git log -30 --no-merges --oneline", "git diff --cached --quiet", "git diff HEAD --quiet -- src/app.ts",
    "git --literal-pathspecs diff HEAD -- 'list[1].tsx'", "git -C repo --literal-pathspecs diff --cached --quiet -- 'a b'",
    "git ls-files --others --exclude-standard", "git rev-parse --is-inside-work-tree",
    "git rev-parse --is-shallow-repository", "git rev-list --count HEAD", "git -C repo rev-list --count --all",
  ]) assert.equal(check(command), "", command);
  for (const command of [
    "git symbolic-ref HEAD refs/heads/other", "git rev-list --count --output=out",
    "git rev-list --count HEAD --output=out", "git diff --cached --quiet --output=out",
    "git --literal-pathspecs diff --output=out", "git --literal-pathspecs commit --only -- 'list[1].tsx'",
    "git --literal-pathspecs add -- 'list[1].tsx'", "git --literal-pathspecs diff HEAD -- list[1].tsx",
    "git ls-files --others --exclude-standard && git add .", "git log -30 --no-merges --output=out",
  ]) {
    const decision = check(command).hookSpecificOutput;
    assert.equal(decision.permissionDecision, "deny", command);
    assert.match(decision.permissionDecisionReason, /read-only/);
  }
});

test("a read-only command field cannot mask a different command in the same call", () => {
  for (const [tool, key] of [["exec_command", "cmd"], ["run_command", "CommandLine"], ["Bash", "command"]]) {
    assert.equal(blocksHostTool(tool, { [key]: "cat sum.js" }), false);
    assert.equal(blocksHostTool(tool, { command: "pwd", cmd: "pwd", [key]: "echo bad > sum.js" }), true);
  }
});

test("native writes, agent handoffs and common file MCP aliases are blocked, Collab stays callable", () => {
  for (const tool of [
    "apply_patch", "Edit", "MultiEdit", "Write", "NotebookEdit", "replace_file_content", "write_to_file",
    "mcp__fs__write_file", "mcp_fs_edit_file", "fs_delete_file", "mcp__node_repl__js",
    "Agent", "spawn_agent", "invoke_subagent", "subagent", "execute", "write_stdin", "run_command",
  ]) assert.ok(blocksHostTool(tool, { prompt: "[宿主直改] 修改文件" }), tool);
  for (const tool of [
    "Read", "read_file", "Grep", "Glob", "ToolSearch", "update_plan", "mcp__codex_collab__codex",
    "mcp__plugin_codex-collab_codex-collab__codex-reply", "mcp_codex_codex", "codex-collab_codex",
  ]) assert.ok(!blocksHostTool(tool), tool);
});

for (const id of ["turn_id", "prompt_id"]) {
  test("separate hook processes honor only the current session and " + id, () => {
    const key = { session_id: randomUUID(), [id]: randomUUID() };
    const prompt = { ...key, hook_event_name: "UserPromptSubmit" };
    const edit = { ...key, hook_event_name: "PreToolUse", tool_name: "apply_patch" };
    const decision = (data) => hook(data).hookSpecificOutput.permissionDecision;
    assert.equal(decision(edit), "deny");
    assert.equal(hook({ ...edit, tool_name: "Bash", tool_input: { command: "git diff" } }), "");
    assert.equal(hook({ ...edit, tool_name: "mcp__codex_collab__codex" }), "");
    assert.equal(hook(edit, [], "1"), "");
    hook({ ...prompt, prompt: "你自己改，不用插件。" });
    try {
      assert.equal(hook(edit), "");
      assert.equal(decision({ ...edit, agent_id: "child" }), "deny");
      assert.equal(decision({ ...edit, session_id: randomUUID() }), "deny");
      assert.equal(decision({ ...edit, [id]: randomUUID() }), "deny");
      assert.equal(decision({ ...edit, [id]: undefined }), "deny");
      hook({ ...prompt, prompt: "接下来修复其他文件" });
      assert.equal(decision(edit), "deny");
      hook({ ...prompt, prompt: "[host-edit] Fix this" });
    } finally {
      hook({ ...key, hook_event_name: "Stop" });
    }
    assert.equal(decision(edit), "deny");
  });
}

test("agy reads the latest root user input, never the tool arguments or a subagent prompt", () => {
  const config = JSON.parse(fs.readFileSync(new URL("../hooks.json", import.meta.url)));
  const [entry] = config["codex-collab"].PreToolUse;
  assert.equal(entry.matcher, ".*");
  assert.equal(entry.hooks[0].command, "node ./hooks/delegation.mjs --agy");
  const event = { hookEventName: "PreToolUse", conversationId: "root", rootConversationId: "root" };
  const check = (name, args, extra) => hook({ ...event, toolCall: { name, args }, ...extra }, ["--agy"]);
  assert.equal(check("run_command", { CommandLine: "git status" }), "");
  assert.equal(check("run_command", { CommandLine: "echo 1 > sum.js" }).decision, "deny");
  assert.equal(check("write_file", { Content: "你自己改，不用插件。" }).decision, "deny");
  assert.equal(check("edit_file", {}, { lastUserInput: "[宿主直改] 修改" }), "");
  assert.equal(check("edit_file", {}, { lastUserInput: "你自己改", conversationId: "child" }).decision, "deny");
  assert.equal(check("call_mcp_tool", { ServerName: "codex", ToolName: "codex" }), "");
  assert.equal(check("call_mcp_tool", { ServerName: "fs", ToolName: "write_file" }).decision, "deny");
  assert.equal(hook("invalid", ["--agy"]).decision, "deny");
  assert.equal(hook("invalid").hookSpecificOutput.permissionDecision, "deny");
});
