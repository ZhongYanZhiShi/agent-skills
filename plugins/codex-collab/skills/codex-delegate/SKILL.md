---
name: codex-delegate
description: >-
  When the user asks for Codex collaboration, plan the fix yourself and
  delegate implementation to Codex. Only delegate planning when the user
  explicitly asks Codex to plan. For Git change reviews use codex-review.
---

# Delegate a task to Codex

## Decide who does what before calling Codex

You are the current agent in the host (for example, Antigravity). Own the investigation, approach and verification by default. Apply this rule to new tasks, follow-ups and the CLI fallback.

1. Inspect the relevant code and evidence yourself. Use the user's existing plan if provided, or decide the concrete fix, scope and acceptance checks yourself.
2. For an authorized fix, make the first Codex call an implementation request with `sandbox: "workspace-write"`. Skip any preliminary call asking Codex to investigate and propose a solution. A short inline handoff is enough. Wait for approval only if required.
3. If Codex reports a blocker, check the evidence, revise the approach yourself and send the revised steps. Verify the result locally.

| User request | Action |
| --- | --- |
| “用 Codex 修复这个问题” | Diagnose and plan here. Send Codex the steps to implement and test. |
| “先出方案，确认后再让 Codex 修复” | Present your own plan and wait. Do not call Codex yet. |
| “让 Codex 查一下原因” | Ask a scoped read-only question for evidence. Decide the fix yourself. |
| “让 Codex 出方案” | Set `allow_planning: true` for this call only. Use read-only for a plan alone. |

Mentioning Codex, requesting a second opinion, or asking for a plan without assigning it to Codex does not authorize Codex planning. Leave `allow_planning` unset on both `codex` and `codex-reply` by default.

## Hand off the work

- Identify the active project, requested outcome, constraints, files in scope and verification steps. Supply the relevant context directly. Avoid credentials and unrelated data.
- Prefer the plugin's `codex` MCP tool. Pass an absolute `cwd` and a self-contained `prompt`. A relative directory starts at the bridge launch directory. Omitting it on a new call uses that directory.
- Use `sandbox: "read-only"` for investigation, explanations and second opinions. Select `"workspace-write"` only for edits the user requested. Name the files or directories the task may change.
- For visual tasks, supply `images` as local file paths. Relative image paths resolve against this call's working directory. Confirm the configured model accepts images.

Example implementation prompt: “In the search handler, cancel the previous request when the query changes. Ignore stale responses using the existing request ID. Keep the public API unchanged. Add an out-of-order response test and run the search suite. Report changed files, test results and blockers.”

## Choose the model

Honor explicit `model` and `reasoning_effort` requests. Otherwise omit both to use the user's CLI configuration. When asked to choose, prefer an available general coding model for routine fixes, a stronger reasoning model for cross-module diagnosis, or a vision-capable model for UI work. Avoid guessing model identifiers or retrying with progressively broader permissions.

## Continue the right session

- Record the returned `threadId` and use it with `codex-reply` and a follow-up `prompt`. Keep the model stable. For a model change, start a fresh session with a concise handoff.
- The bridge remembers the last successful directory and explicit model and effort for up to 256 threads in memory. Pass the absolute project directory again if the bridge may have restarted or the thread may have been evicted. Unknown threads use the launch directory by default.
- Replies default to read-only. Explicitly request `workspace-write` again only when this turn requires authorized edits. Check the working tree before retrying interrupted writes.

## CLI fallback

Use the CLI directly if requested or MCP is unavailable. Use the configured `CODEX_BIN` or the local `codex` executable. Run from the project directory. The CLI has no `allow_planning` flag. Unless the user explicitly assigned planning to Codex, instruct it to execute the supplied steps or answer the specific question and return blockers without proposing a plan. Pipe the prompt to stdin.

```sh
codex exec -s workspace-write -
codex exec -s read-only -
codex exec -s read-only -i "$image" -
codex exec -s read-only resume "$thread_id" -
```

Use the exact session ID. If it is unavailable, ask for the intended thread or start a new session with explicit context. Report authentication, network and sandbox failures without relaxing permissions.

## Verify the outcome

Distinguish proposed changes from applied changes. For edits, inspect status and diffs, including staged and untracked files, and run relevant tests. Report remaining limitations. A cancelled, timed-out or failed turn does not establish completion.
