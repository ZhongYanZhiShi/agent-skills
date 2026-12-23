---
name: codex-review
description: Use for read-only Git reviews of staged or uncommitted changes, a branch diff or a commit with the local Codex CLI, including focused reviews and second opinions.
---

# Review code with Codex

## Establish the target

Use the plugin's `codex-review` MCP tool. If you are already the Codex Collab worker, review directly without starting another session. Pass the absolute repository directory as `cwd`. Relative directories start at the bridge launch directory. Check the Git root and current branch before choosing the scope.

| User request | Tool argument |
| --- | --- |
| Working tree, including staged, unstaged and untracked changes | `uncommitted: true` |
| Staged changes only | `cwd` and `prompt` without scope flags, e.g. “Review only git diff --cached. Ignore unstaged and untracked changes. Report an empty index without widening the scope.” |
| Branch diff | `base` with the verified target branch |
| One commit | `commit` with the verified SHA |

Use at most one scope. For staged-only reviews, verify findings against `git diff --cached`, including partial hunks. For a branch review, prefer the requested target or the PR base. Otherwise resolve `git rev-parse --abbrev-ref refs/remotes/origin/HEAD`. Check its exit status and verify the merge base with HEAD. Clarify an unavailable or ambiguous base. Never silently substitute the working tree.

## Choose the review

- **Standard** — send the scope alone. The bridge uses native CLI review. Omitting both scope and prompt defaults to uncommitted changes.
- **Focused** — send the same scope and a `prompt` naming the concern, such as cancellation during a write. The bridge uses read-only execution with explicit scope instructions. Verify the reported diff matches the requested target.
- **Adversarial** — include the scope and ask for concrete counterexamples, failure paths, races, data loss and missing validation. Request reproducible evidence and the smallest relevant file and line range.
- A `prompt` alone invokes a custom native review. Include the target in the prompt if using this mode.

Honor explicit `model` and `reasoning_effort` requests. Otherwise use the local CLI defaults. When asked to choose, prefer an available general coding model for routine reviews and a stronger reasoning model for difficult concurrency or architecture reviews.

## CLI fallback

With the plugin guard active, use MCP and report any blocker. Only when using the standalone skill without the guard, run the configured `CODEX_BIN` or local `codex` from the verified repository directory. Set `CODEX_COLLAB_WORKER=1` only for the child process.

```sh
CODEX_COLLAB_WORKER=1 codex exec -s read-only review --uncommitted
CODEX_COLLAB_WORKER=1 codex exec -s read-only review --base "$base"
CODEX_COLLAB_WORKER=1 codex exec -s read-only review --commit "$sha"
```

For a focused or adversarial review, pipe the precise Git scope and a request for findings and evidence only to `CODEX_COLLAB_WORKER=1 codex exec -s read-only -`. Prohibit further delegation. Do not combine native review scope flags with a positional prompt. Report authentication, network and sandbox failures without relaxing permissions.

## Report findings

Ask Codex for findings and evidence. Confirm the review completed and check referenced code. Order findings by severity. For each, give the file and lines, trigger, impact and evidence. Separate confirmed defects from hypotheses. If no issues are found, state the reviewed scope, checks and gaps. Report incomplete reviews explicitly.

Review alone does not authorize edits. If the user requested repairs, the host decides the fix and hands concrete steps to the worker through `codex-delegate`. Only ask the worker to design a solution when the user explicitly assigns it planning.
