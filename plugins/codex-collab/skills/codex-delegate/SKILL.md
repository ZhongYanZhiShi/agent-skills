---
name: codex-delegate
description: >-
  Delegate coding investigation, debugging, rescue tasks, or second-opinion
  analysis to the local OpenAI Codex agent via its MCP server or CLI.
  Use when the user wants Codex to analyze a bug, propose an alternative design,
  or implement/fix a scoped task.
---

# Delegate Tasks to Codex

Delegate tasks to the local OpenAI Codex agent using either the bundled **Codex MCP server** (preferred) or the local **Codex CLI** (`codex exec`).

## 1. Model & Reasoning Selection

Always honor any `model` or `reasoning_effort` explicitly requested by the user. Otherwise, route across the 3 active tiers (or omit `model` to fall back to `~/.codex/config.toml` if a specific model tier is unavailable):

| Task Type | `model` | `reasoning_effort` | Rationale |
| :--- | :--- | :--- | :--- |
| **Everyday coding & iteration** (clear-spec features, localized bug fixes, tests, long iterative sessions) | `gpt-6.2-sol` | `medium` (`high` for multi-file changes) | Fast, quota-friendly, 500K default context window. |
| **Complex engineering & diagnosis** (architecture design, cross-module debugging, complex refactors, hard second opinions) | `gpt-6.2-astra` | `medium` (`high` for the hardest problems) | Strongest reasoning; solves hard issues cleanly without excessive retries. |
| **Visual / UI & Computer Use** (screenshot-to-code, layout/UI verification with design mockups, visual inspection) | `gpt-6.1-terra` | `medium` | Specialized for visual understanding and UI/computer-use with 500K context; attach images via `images`. |

*(Avoid delegating trivial micro-edits to Codex; handle them directly. Use `gpt-6-luna` only if the user explicitly asks for ultra-low-cost batch execution. Do not pick superseded legacy models such as `gpt-6.1-sol`, `gpt-6-astra`, or `gpt-5.6-*` unless explicitly requested.)*

### Routing Guardrails

1. **Escalate model instead of brute-forcing Sol**: If `gpt-6.2-sol` fails to isolate root cause or loops after 1–2 turns, do **not** crank `gpt-6.2-sol` up to `xhigh`/`max`. Open a fresh session with `gpt-6.2-astra` (`medium` or `high`) instead.
2. **Do not switch models mid-thread**: Keep the original model when calling `codex-reply` / `codex exec resume` (switching models mid-session can drop retained reasoning state). When changing models, start a new `codex` session with a concise handoff summary.

## 2. Preferred: Codex MCP Server (`codex` / `codex-reply`)

This plugin runs a cross-platform (macOS / Windows / Linux) local stdio MCP bridge via Node.js backed by the local Codex CLI (auto-resolving `CODEX_BIN`, standalone `codex` on `PATH` and standard user directories, and falling back to macOS Codex Desktop's bundled CLI).

- Call `codex` to start a task, passing:
  - `prompt`: clear, self-contained instructions, relevant file paths, and expected output.
  - `cwd` selects the working directory. Pass the active project's absolute path, or a path relative to the bridge launch directory. Omitting it uses the bridge launch directory.
  - `model` and `reasoning_effort`: selected per Section 1 above.
  - `images` accepts local image files for visual tasks. The bridge resolves relative paths against this call's working directory, checks each file, and passes the same absolute path to `-i`.
  - `sandbox`:
    - `"read-only"` for investigation, root-cause analysis, architecture critique, or second opinions (default).
    - `"workspace-write"` only when the user explicitly wants Codex to edit files in the workspace.
- Call `codex-reply` with the returned `threadId` to continue with the original model. Pass `cwd` again for project-relative images. Omitting it on a follow-up uses the bridge launch directory for that turn.
- Both tools report an invalid directory's absolute path and the reason before checking images or starting the CLI.

## 3. Fallback: Local Codex CLI (`codex exec`)

If the MCP server is unavailable or the user specifically requests CLI execution, prefer the standalone `codex` CLI (falling back to macOS Codex Desktop's bundled binary if standalone `codex` is not installed):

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

- **Read-only investigation / complex diagnosis (`gpt-6.2-astra`)**:
  ```bash
  "$CODEX_BIN" exec -C <repo_dir> -m gpt-6.2-astra -c model_reasoning_effort='"medium"' -s read-only "<prompt>"
  ```
- **Scoped code fix / feature implementation (`gpt-6.2-sol`)**:
  ```bash
  "$CODEX_BIN" exec -C <repo_dir> -m gpt-6.2-sol -c model_reasoning_effort='"medium"' -s workspace-write "<prompt>"
  ```
- **Visual / UI task with screenshot (`gpt-6.1-terra`)**:
  ```bash
  "$CODEX_BIN" exec -C <repo_dir> -m gpt-6.1-terra -c model_reasoning_effort='"medium"' -i <image_path> -s read-only "<prompt>"
  ```
- **Resume the last Codex session**:
  ```bash
  "$CODEX_BIN" exec resume --last "<follow-up prompt>"
  ```
  *(On Windows PowerShell, invoke via `& $CODEX_BIN ...` and quote the TOML override as `-c 'model_reasoning_effort="medium"'`.)*

Note: Codex CLI requires outbound network access and `~/.codex/` auth. Try sandboxed first; if blocked by network/auth restrictions, retry with `BypassSandbox: true`.

## 4. Verification After Delegation

1. Summarize Codex's conclusions and proposed/applied changes concisely.
2. Whenever Codex ran with `workspace-write`, inspect `git status` and `git diff` (and run relevant tests if applicable) before reporting completion to the user.
