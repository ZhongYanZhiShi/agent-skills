---
name: codex-delegate
description: >-
  Delegate a scoped coding task, debugging investigation, or second opinion
  to the local Codex CLI. Use when the user asks for Codex collaboration.
  For Git change reviews use codex-review.
---

# Delegate a task to Codex

## Define the task

- Identify the active project, requested outcome, constraints, files in scope and verification steps. Supply the relevant context directly. Avoid credentials and unrelated data.
- Prefer the plugin's `codex` MCP tool. Pass an absolute `cwd` and a self-contained `prompt`. A relative directory starts at the bridge launch directory. Omitting it on a new call uses that directory.
- Use `sandbox: "read-only"` for investigation, explanations and second opinions. Select `"workspace-write"` only for edits the user requested. Name the files or directories the task may change.
- For visual tasks, supply `images` as local file paths. Relative image paths resolve against this call's working directory. Confirm the configured model accepts images.

## Choose the model

Honor explicit `model` and `reasoning_effort` requests. Otherwise omit both to use the user's CLI configuration. When asked to choose, prefer an available general coding model for routine fixes, a stronger reasoning model for cross-module diagnosis, or a vision-capable model for UI work. Avoid guessing model identifiers or retrying with progressively broader permissions.

## Continue the right session

- Record the returned `threadId` and use it with `codex-reply` and a follow-up `prompt`. Keep the model stable. For a model change, start a fresh session with a concise handoff.
- The bridge remembers the last successful directory and explicit model and effort for up to 256 threads in memory. Pass the absolute project directory again if the bridge may have restarted or the thread may have been evicted. Unknown threads use the launch directory by default.
- Replies default to read-only. Explicitly request `workspace-write` again only when this turn requires authorized edits. Check the working tree before retrying interrupted writes.

## CLI fallback

Use the CLI directly if requested or MCP is unavailable. Use the configured `CODEX_BIN` or the local `codex` executable. Run from the project directory. Pipe the prompt to stdin using the following command forms.

```sh
codex exec -s read-only -
codex exec -s workspace-write -
codex exec -s read-only -i "$image" -
codex exec -s read-only resume "$thread_id" -
```

Use the exact session ID. If it is unavailable, ask for the intended thread or start a new session with explicit context. Report authentication, network and sandbox failures without relaxing permissions.

## Verify the outcome

Distinguish proposed changes from applied changes. For edits, inspect status and diffs, including staged and untracked files, and run relevant tests. Report remaining limitations. A cancelled, timed-out or failed turn does not establish completion.
