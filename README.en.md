# Agent Skills

[简体中文](README.md) | [English](README.en.md)

This repository maintains reusable Agent skills and plugins. Standalone skills
live under `skills/<skill-name>/`, where the English `SKILL.md` is the required
runtime instruction file and `SKILL.zh-Hans.md` provides a Simplified Chinese
version for readers. Directory-based plugins that bundle MCP servers, scripts,
and skills live under `plugins/<plugin-name>/` (with a `plugin.json` manifest).
Add other resources only when needed to avoid duplicate documentation and
maintenance overhead.

## Directory Structure

```text
skills/
  <skill-name>/
    SKILL.md
    SKILL.zh-Hans.md
    agents/
      openai.yaml
    references/
      ...
plugins/
  <plugin-name>/
    plugin.json
    mcp_config.json
    scripts/
      ...
    skills/
      <skill-name>/
        SKILL.md
```

`SKILL.md` is the primary English file loaded at runtime and describes
triggers, constraints, and execution steps. `SKILL.zh-Hans.md` is the
Simplified Chinese counterpart for readers and is not used for skill
discovery. `zh-Hans` follows BCP 47 and explicitly denotes Simplified Chinese;
use `SKILL.zh-Hant.md` if a Traditional Chinese version is added later.
`agents/openai.yaml` provides the display name, short description, and default
prompt, and should stay synchronized with both language versions.
`references/` stores longer reference material, templates, or examples that
should be loaded only when needed instead of expanding `SKILL.md`.

Skill directories do not need a `README.md` by default. Add one only for
maintainer-facing notes that should not be loaded at runtime.

## Included Skills

| Skill | Purpose |
| --- | --- |
| [`skills/audit-compat-workarounds`](skills/audit-compat-workarounds/SKILL.md) | Audits project-maintained compatibility code, dependency patches, and defect workarounds to identify which are still needed, which are cleanup candidates, and which need more evidence. |
| `skills/audit-project` | Performs comprehensive read-only reviews of React, Next.js, Vue, Nuxt, Node.js, and monorepo projects, reporting coverage, evidence, prioritized risks, optimizations, and refactoring recommendations. |
| `skills/audit-git-history-sensitive-data` | Audits Git history for secrets, personal information, local paths, and other sensitive data, reporting only redacted evidence. |
| `skills/commit-message` | Generates Conventional Commit messages according to project conventions and history, and runs local `git commit` only when explicitly requested; defaults to Simplified Chinese when the language cannot be determined. |
| `skills/code-simplify` | Reviews or simplifies specified files, patches, commit ranges, or current changes for reuse, maintainability, and efficiency. |
| `skills/frontend-file-structure` | Plans, reviews, or refactors file structures and directory boundaries for React, Vue, Next.js, Nuxt, Vite, and similar frontend projects. |
| `skills/manage-frontend-debug-tools` | Detects React, Vue, Next.js, Nuxt, and workspaces, then compares Stars and manages only project-local debugging packages, not browser extensions. |
| `skills/post-code-reflection` | Explains implementation decisions, compares alternatives, and captures lessons when learning or reflection is requested; practice is optional. |
| `skills/rewrite-git-commit-times` | Schedules Git commits within working hours for today by default, using official calendars for explicit scopes. Apply with `--apply <preview_id>` from the preview. |
| `skills/rust-desktop-test-routing` | Routes testing and acceptance evidence for native Rust desktop apps (Tauri, Wry, egui, iced, Slint, GPUI) by the real runtime surface, preventing browser-only checks from being reported as native desktop acceptance. |
| `skills/shadcn-guidelines` | Applies extensible shadcn usage rules against the project's actual implementation and context across components, interaction, layout, and styling. |

## Included Plugins

| Plugin | Host | Purpose |
| --- | --- | --- |
| [`plugins/codex-collab`](plugins/codex-collab/plugin.json) | Claude Code, Codex, OpenCode 2.x, Pi, Antigravity | The host investigates, plans and verifies. It delegates implementation and tests to the local Codex CLI over MCP by default. Read-only questions and Git reviews are also supported. |

With the full plugin enabled, just ask “Fix out-of-order search results.” The host owns the plan even inside Codex. Only an explicit request such as “Have the plugin's Codex design the fix” delegates planning. Analysis, reviews and plan-only requests stay read-only.

**Direct host writes are blocked by default.** Start a user message with `[host-edit] Fix search`, `[宿主直改] 修复搜索` or “你自己改，不用插件。” for one turn of direct editing. Normal host approvals still apply. The next user turn returns to delegation. Use the fixed prefix for an unambiguous opt-out.

The host can inspect files and verify changes with read tools and simple commands such as `rg`, `cat`, `git status` and `git diff`. The plugin blocks common file edits, launching other coding agents and commands it cannot identify as read-only. Send builds, scripts and tests to the worker. Report a blocker if delegation is unavailable. The guard covers tools exposed to plugin hooks. Filesystem permissions remain the enforcement boundary.

Start a new session after updating a managed installation. In Codex, review and trust `UserPromptSubmit`, `PreToolUse` and `Stop` in `/hooks`. Enable plugin hooks in Claude Code and agy and load the full plugin in OpenCode and Pi. Standalone skills and MCP servers cannot intercept host tools.

## Maintenance Conventions

Use the [skill regression scenarios](tests/skill-scenarios.md) to check affected requests
and side effects. The automated script and plugin checks are at the end of the checklist.

When adding or modifying a skill, first ensure that the `name` and
`description` fields in the `SKILL.md` frontmatter accurately cover its
triggering scenarios. Then maintain the body and update `SKILL.zh-Hans.md` in
sync. The `description` should explain when to use the skill without repeating
the full workflow, so the model does not skip the body after reading only the
description.

Keep `SKILL.md` concise and prioritize core decisions, constraints, and
execution steps. Put long templates, detailed examples, and domain references
under `references/`, and explain in `SKILL.md` when to read them.

Skills that perform commits must respect local safety boundaries: do not push
automatically, bypass hooks, or use destructive Git commands to work around
problems.

Before committing, stage only files related to the target skill. Do not include
`.DS_Store`, temporary scripts, cache directories, or other unfinished skills.
