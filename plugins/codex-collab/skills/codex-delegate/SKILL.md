---
name: codex-delegate
description: >-
  Use by default for requested code changes, including bug fixes, features,
  refactors, tests and follow-up edits, even when Codex is not mentioned.
  Also use for explicit Codex collaboration. Exclude workers, direct-work
  requests and Git reviews (codex-review).
---

# Delegate a task to Codex

## Decide who does what before calling Codex

The host is the agent talking to the user, including when the host is Codex. The worker is the separate Codex CLI session started by this plugin. If you are that worker, execute the handoff directly and never invoke this skill, the bridge or another Codex session.

1. Inspect the relevant code and evidence yourself. Use the user's existing plan if provided, or decide the concrete fix, scope and acceptance checks yourself.
2. For authorized edits, delegate implementation and tests in the first call with `sandbox: "workspace-write"`. Skip a preliminary planning call. A short inline handoff is enough. Respect plan mode, required approvals and explicit requests to work directly or use another workflow.
3. If Codex reports a blocker, check the evidence, revise the approach yourself and send the revised steps. Verify the result locally.

| User request | Action |
| --- | --- |
| “修复这个问题” or “用 Codex 修复这个问题” | Diagnose and plan here. Send the worker the steps to implement and test. |
| “按刚才的方案实现” | Send the agreed steps. Use `codex-reply` for the same task and request write access again. |
| “先出方案，确认后再让 Codex 修复” | Present your own plan and wait. Do not call Codex yet. |
| “让插件里的 Codex 查一下原因” | Ask a scoped read-only question for evidence. Decide the fix yourself. |
| “让插件里的 Codex 出方案” | Set `allow_planning: true` for this call only. Use read-only for a plan alone. |
| “让插件里的 Codex 自行决定怎么修并实施” | The user delegated both decisions and edits. Set `allow_planning: true` and `sandbox: "workspace-write"` for this call only. |
| “[宿主直改] 修复搜索” or “你自己改，不用插件。” | Work directly in the host for this user turn only. |

Leave `allow_planning` unset on both `codex` and `codex-reply` unless the user explicitly assigns planning to the worker. In a Codex host, an ambiguous “Codex，出个方案” addresses the host. A second opinion or a request to implement does not delegate planning.

## Hand off the work

- Identify the active project, requested outcome, constraints, files in scope and verification steps. Supply the relevant context directly. Avoid credentials and unrelated data.
- Use this plugin's `codex` MCP tool, with the host's server prefix if needed. Pass the absolute project `cwd` and a self-contained `prompt`. Relative directories start at the bridge launch directory, which can be the plugin installation.
- Use `sandbox: "read-only"` for investigation, explanations and second opinions. Select `"workspace-write"` only for edits the user requested. Name the files or directories the task may change.
- For visual tasks, supply `images` as local file paths. Relative image paths resolve against this call's working directory. Confirm the configured model accepts images.

Example implementation prompt: “In the search handler, cancel the previous request when the query changes. Ignore stale responses using the existing request ID. Keep the public API unchanged. Add an out-of-order response test and run the search suite. Report changed files, test results and blockers.”

## Choose the model

Honor explicit `model` and `reasoning_effort` requests. Otherwise omit both to use the user's CLI configuration. When asked to choose, prefer an available general coding model for routine fixes, a stronger reasoning model for cross-module diagnosis, or a vision-capable model for UI work. Avoid guessing model identifiers or retrying with progressively broader permissions.

## Continue the right session

- Record the returned `threadId` and use it with `codex-reply` and a follow-up `prompt`. Keep the model stable. For a model change, start a fresh session with a concise handoff.
- The bridge remembers the last successfully selected project and explicit model and effort for up to 256 threads in memory. After a restart or eviction, only read-only calls can default to the launch directory. Supply the absolute project directory again for edits.
- Replies default to read-only. Explicitly request `workspace-write` again only when this turn requires authorized edits. Check the working tree before retrying interrupted writes.

## Write guard

Use read tools and simple inspection commands in the host. If an inspection is blocked, request only the missing evidence with the project `cwd` and `sandbox: "read-only"`. Keep plan-only requests in the host. For authorized edits, send the chosen change and tests to the worker. Never use another agent or shell command to bypass the guard. If MCP is unavailable, report the blocker. A leading `[host-edit]` or `[宿主直改]` in the current user message enables direct edits for that turn, subject to normal host permissions.

When using the skill alone without the plugin guard, the CLI can serve as a fallback. Run `CODEX_BIN` or local `codex` from the project directory. Set `CODEX_COLLAB_WORKER=1` only for the child process. Pipe the handoff to stdin. Identify the worker and prohibit further delegation. The CLI has no `allow_planning` flag. Unless explicitly assigned planning, instruct it to carry out the supplied steps and return blockers without proposing a plan.

```sh
CODEX_COLLAB_WORKER=1 codex exec -s workspace-write -
CODEX_COLLAB_WORKER=1 codex exec -s read-only -
CODEX_COLLAB_WORKER=1 codex exec -s read-only -i "$image" -
CODEX_COLLAB_WORKER=1 codex exec -s read-only resume "$thread_id" -
```

Use the exact session ID. If it is unavailable, ask for the intended thread or start a new session with explicit context. Report authentication, network and sandbox failures without relaxing permissions.

## Verify the outcome

Distinguish proposed changes from applied changes. Inspect status and diffs, including staged and untracked files. Check test output and request missing checks from the worker. A cancelled, timed-out or failed turn does not establish completion.
