---
name: codex-review
description: >-
  Run a standard or adversarial code review using the local OpenAI Codex CLI
  (standalone CLI or Codex Desktop bundled runtime). Use when the user asks Codex
  to review uncommitted changes, a branch diff, a commit, or perform an
  adversarial / critical second-opinion review.
---

# Codex Code Review

Use the local OpenAI Codex agent (via the bundled **Codex MCP server** or local Codex CLI) to review code changes in the current Git repository.

## 1. Model & Reasoning Selection

Always honor any `model` or `reasoning_effort` explicitly requested by the user. Otherwise, route automatically (or omit `model` to fall back to `~/.codex/config.toml` if a specific model tier is unavailable):

| Review Type | `model` | `reasoning_effort` | Rationale |
| :--- | :--- | :--- | :--- |
| **Standard review** (uncommitted diff, routine PR / commit) | `gpt-6.2-sol` | `medium` (`high` for large/multi-module diffs) | Fast, cost-efficient, 500K default context window. |
| **Adversarial / security / concurrency / architecture review** | `gpt-6.2-astra` | `medium` (`high` for critical or high-risk changes) | Deepest reasoning for catching subtle edge cases and flaws. |

## 2. Preferred: Codex MCP Server (`codex-review` / `codex`)

This plugin runs a cross-platform (macOS / Windows / Linux) local MCP bridge via Node.js backed by the local Codex CLI (auto-resolving `CODEX_BIN`, standalone `codex` on `PATH` and standard user directories, and falling back to macOS Codex Desktop's bundled CLI), avoiding terminal sandbox friction.

- **Standard review**: Call `codex-review` with:
  - `cwd` is required. Pass the target Git repository directory as an absolute path or relative to the bridge launch directory. A missing directory argument stops the review immediately. An invalid directory reports its absolute path and the reason before the bridge starts the CLI.
  - One scope: `uncommitted: true`, `base: "main"`, or `commit: "<SHA>"`
  - `model: "gpt-6.2-sol"`, `reasoning_effort: "medium"` (or `"high"` for large diffs)
- **Adversarial / skeptical review**: Call `codex-review` with `model: "gpt-6.2-astra"`, `reasoning_effort: "medium"` (or `"high"`), and a challenge-oriented `prompt` (or call `codex` with `sandbox: "read-only"` and `cwd` set to the repo):
  - Prompt guidance: *"Perform an adversarial code review. Actively try to break this implementation: challenge architectural assumptions, look for subtle edge cases, security vulnerabilities, race conditions, data loss risks, missing validation, and hidden regressions. Prioritize concrete, high-impact findings with file paths and line references."*

## 3. Fallback: Local Codex CLI (`codex exec review`)

If the MCP tool is unavailable or the user explicitly asks to run the CLI directly, prefer the standalone `codex` CLI (falling back to macOS Codex Desktop's bundled binary if standalone `codex` is not installed):

- **macOS / Linux (`bash` / `zsh`)**:
  ```bash
  CODEX_BIN="$(command -v codex || true)"
  [ -x "$CODEX_BIN" ] || CODEX_BIN="$HOME/.local/bin/codex"
  [ -x "$CODEX_BIN" ] || CODEX_BIN="/Applications/Codex.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"
  ```
- **Windows (PowerShell)**:
  ```powershell
  $CODEX_BIN = (Get-Command codex -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source)
  if (-not $CODEX_BIN) { $CODEX_BIN = "$env:USERPROFILE\.local\bin\codex.exe" }
  ```

- **Standard uncommitted review**:
  `"$CODEX_BIN" exec review -m gpt-6.2-sol -c model_reasoning_effort='"medium"' --uncommitted`
- **Branch diff**:
  `"$CODEX_BIN" exec review -m gpt-6.2-sol -c model_reasoning_effort='"medium"' --base main`
- **Specific commit**:
  `"$CODEX_BIN" exec review -m gpt-6.2-sol -c model_reasoning_effort='"medium"' --commit <SHA>`
- **Adversarial / security review**:
  `"$CODEX_BIN" exec review -m gpt-6.2-astra -c model_reasoning_effort='"medium"' "Focus on concurrency bugs, edge cases, and security flaws."`
  *(On Windows PowerShell, invoke via `& $CODEX_BIN ...` and quote the TOML override as `-c 'model_reasoning_effort="medium"'`.)*

Note: CLI execution requires outbound network access and `~/.codex/` credentials. Try sandboxed first; if blocked by network/auth restrictions, retry with `BypassSandbox: true`.

## 4. Presenting Findings

1. Summarize Codex's findings grouped by severity (blocking / high / medium / nits).
2. Spot-check the referenced files and lines before recommending or applying fixes — treat Codex's output as a second opinion, not infallible truth.
3. Do not automatically modify code unless the user asks you to fix the findings.
