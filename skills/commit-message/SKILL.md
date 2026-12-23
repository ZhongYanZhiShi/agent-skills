---
name: commit-message
description: Use when the user asks to commit changes, run git commit, generate a commit message, or write a Conventional Commit from a Git diff in the language established by the project.
---

# Commit Message

## Mode and Scope

- Default to `MESSAGE`. Generate Conventional Commit text without changing Git state. For investigation alone, report the result and stop.
- Use `COMMIT` only for an explicit local commit request. For `REVERT`, likewise distinguish a message request from authorization to revert.
- Push, force-push, reset, stash pop, and file deletion each require explicit authorization.

Read the full supplied patch or requested scope first. For repository context, use these queries as needed. Skip unrelated worktree content for staged-only requests.

For explicit filenames, run from the repository root. Pass each repo-relative path separately after `--`, quote it for the shell and use `git --literal-pathspecs` for every path-limited check, stage and commit. Quoting alone lets Git expand names like `list[1].tsx`. Stop if the resulting paths exceed the requested scope.

```bash
git rev-parse --show-toplevel
git status --short
git diff --cached
git diff
git branch --show-current
git log -30 --no-merges --oneline
```

Check applicable `AGENTS.md`, contributing guides, README, `.github` docs, and commit configuration for explicit language rules. Technology and prose language alone prove no convention. Report missing required facts if queries fail. Never infer an empty diff from failure.

## Choose the Language

Choose one language in this order:

1. The user explicitly selects a language in the current request.
2. Applicable project instructions or configuration explicitly define the commit language.
3. After removing Conventional Commit prefixes, code identifiers, and issue numbers from the latest 30 non-merge commits, one language accounts for more than half of recognizable subjects.
4. If no explicit rule exists, history is insufficient, or no language has a majority, use Simplified Chinese.

Explicit project rules override historical convention. Use the chosen language for the explanatory text in the subject, body, and footer; preserve Conventional Commit tokens such as `type`, `scope`, `BREAKING CHANGE:`, and `Closes`.

## MESSAGE Mode

Use the requested patch or scope. Otherwise use only staged changes. Consult unstaged diffs and relevant untracked files only if the index is empty and the user did not restrict the source to staged content. If the requested scope is empty, say so and stop.

Generate one candidate per independently reversible intent. If the user requests a single message, use the dominant intent for the header and include only essential secondary details in the body. Check the type, scope, and actual behavior. Omit unrelated content, private data, and tool attribution.

## COMMIT Mode

Choose the content before grouping. Preserve unrelated index and worktree changes.

- **Entire staged snapshot** — commit the current index as one unit unless the user requests a split. Skip staging. If empty, stop unless an empty commit was explicitly requested. Never substitute worktree changes.
- **Staged versions of specific paths** — stop if the selection has no staged changes. When other paths are staged, isolate the selected index entries using the [partial index procedure](references/partial-index.md). Never re-add these files or use a path-limited commit, which would read their worktree contents.
- **Entire specified files** — first stage explicitly included new files with `git --literal-pathspecs add -- <paths>`. Include both sides of a rename. When unrelated changes are staged, review the full diff from HEAD and use `git --literal-pathspecs commit --only ... -- <paths>`.
- **Current task** — stage only requested paths or hunks. Use `git --literal-pathspecs add -p -- <paths>` or the `-e` option to separate mixed edits. Isolate any unrelated staged content. Include all changes only on a clear request.

Within that scope, group by independently reversible behavior. Keep directly related tests and generated artifacts with their source unless excluded. The exact snapshot takes precedence over automatic splitting. Otherwise separate independent changes regardless of plans, phases, or ticket labels. Ask only when the intended scope cannot be established safely.

For each commit:

1. Review the entire proposed patch and remaining diff. For an index commit use `git diff --cached` in the selected index. For a path-limited commit use `git --literal-pathspecs diff HEAD -- <paths>`. Check the selected version of each file, including binary content. Verify the group works independently, trace affected callers and failure paths, and check for regressions, security issues and data loss. A broader working-tree review alone is insufficient.
2. If a concrete defect is found, hold the commit and report its location, trigger and impact. Repair only when authorized. Repeat the review whenever the candidate changes.
3. Generate the message and check it and the patch for sensitive information. Check for an empty candidate with the corresponding diff's `--quiet` option (0 empty, 1 changed, any other result is an error). Require explicit `--allow-empty` authorization for empty commits.
4. Commit the reviewed content using `-m` for a single line or `-F` with a temporary file outside the repository for multiple lines. Never bypass hooks or push automatically. Remove only your temporary files.
5. Inspect the actual commit with `git show -1` and compare it with the intended patch and message. Recheck the original index, remaining diff and status. Report discrepancies before continuing. Give the review result, hash, message and remaining changes.

## Sensitive Information

Before creating each commit, including a revert, inspect the paths, content, and commit message it will introduce. Look for home-directory paths containing a real username, personal contact or account details, passwords, tokens, and private keys. Inspect newly added or changed screenshots, logs, and exports when the staged text diff does not show their contents. Distinguish real data from placeholders, public project contacts, and sensitive values being removed.

If an item appears to expose private data, hold the commit and report its category and a redacted location. Never silently alter a requested exact snapshot. Within the authorized scope, replace it with a relative path or placeholder, or leave the affected hunk out if the commit still works independently. Preserve local data and ask the user when inclusion is ambiguous. Recheck the final candidate and message before committing.

## REVERT Mode

Use this fixed format:

```text
revert: <original subject>

This reverts commit <hash>.
```

If the target hash cannot be determined, ask the user instead of guessing. Confirm that the hash matches the user's intent before reverting.

## Output Rules

When the user asks only for a message, output plain commit-message text with no code fence or reasoning. For multiple atomic groups, output only the candidate messages separated by two blank lines. When the user requests a commit, briefly report the message and hash on success; on failure, report the cause and next step.

Format:

```text
<type>(<scope>): <subject>

<body>

<footer>
```

Only the header is required. Omit unused body or footer sections and their adjacent blank lines.

## Header

Choose a type from this list:

| type | Purpose |
| --- | --- |
| feat | Add user-visible functionality |
| fix | Correct a defect or erroneous behavior |
| refactor | Change internal structure without changing external behavior |
| perf | Deliver a verified performance improvement |
| style | Make formatting, whitespace, semicolon, or lint-only changes |
| docs | Change documentation |
| test | Add or modify tests |
| build | Change build systems, dependency management, or packaging |
| ci | Change CI/CD configuration |
| chore | Perform maintenance that does not affect product behavior |
| revert | Revert a commit |

The scope is optional. Prefer a component, page or module, directory, or specific business domain. Omit it for unrelated cross-module changes with no shared boundary. Do not use vague scopes such as `misc`, `common`, or `update`, or coordination identifiers such as `M0-1`, `P0`, `phase-2`, `sprint-7`, or `TASK-123`.

Write the subject naturally in the selected language using a concise imperative action and no ending punctuation. In Simplified Chinese, use an imperative verb-object phrase no longer than 50 Chinese characters and avoid filler words such as “了”, “的”, “的问题”, “进行”, “为了”, and “来”. Keep other languages concise and on one line.

The subject must describe the concrete functionality, behavior, defect, configuration, or documentation change contained in the diff. Never use a plan, roadmap, milestone, phase, sprint, or ticket identifier as the subject or as a substitute for that description. If the project or user explicitly requires traceability, keep the concrete subject and add `Refs: <ID>` in the footer; otherwise omit the identifier. A planning-only documentation diff must still name the exact documented change, such as a recorded build result, rather than claiming only that a phase is complete.

## Body and Footer

Write only the header by default. Add a body only when omitting it would hide essential behavior, motivation, impact, or migration information that the subject cannot express. File count, diff size, and logic complexity alone do not justify a body; omit it when uncertain.

Use at most five `-` bullets, each on its own line with real newlines. Avoid escaped newlines, repetition, filler, file lists, or line-by-line diff summaries. Condense longer bodies. Split by independent intent only when the scope permits.

For an explicit incompatible change, start the footer with `BREAKING CHANGE:` and explain the impact and migration. Use `Refs: <ID>` only when the user or project explicitly requires non-closing traceability. Add `Closes #<ID>` only when the user, branch name, diff, or context explicitly supplies an issue number and the commit closes that issue.

## Forbidden Content

Do not invent AI-agent, tool, or platform attribution, generated-by text, bot links, or emoji watermarks. Allow the factual `BREAKING CHANGE`, `Refs`, and `Closes` footers defined above. Add other trailers only when the user or project requires them; never fabricate a human co-author, sign-off identity, or attestation.

## Examples

```text
fix(editor): 保留组合输入中的未提交文本

Refs: TASK-123
```

Include that footer only when traceability is required. For an incompatible change:

```text
feat(api): 统一接口响应结构

BREAKING CHANGE: 响应体从 { data, code } 改为 { data, status, message }，调用方需要适配字段读取逻辑
```
