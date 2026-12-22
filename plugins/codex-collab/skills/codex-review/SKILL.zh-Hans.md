---
name: codex-review
description: 使用本机 Codex CLI 审查未提交的改动、Git 分支差异或单个提交，适用于常规审查、专项审查、对抗式审查和独立复核。
---

# 使用 Codex 审查代码

## 确认范围

先确认仓库根目录和当前分支，再调用插件的 `codex-review` MCP 工具，将仓库绝对路径作为 `cwd` 传入。相对路径以桥接器启动目录为基准。如果已是插件里的执行者，直接审查，不再启动其他会话。

| 用户请求 | 工具参数 |
| --- | --- |
| 暂存、未暂存和未跟踪的改动 | `uncommitted: true` |
| 分支差异 | 用 `base` 指定确认过的基准分支 |
| 单个提交 | 用 `commit` 指定确认过的 SHA |

每次最多指定一种范围。分支审查优先使用用户指定的目标或 PR 基准，否则通过 `git symbolic-ref --short refs/remotes/origin/HEAD` 检查本地记录的远端默认分支，核实与 HEAD 的合并基点。目标有歧义时先澄清，不擅自改为审查工作区。

## 选择方式

- 常规审查只传范围，使用 CLI 原生审查。范围和提示均省略时默认审查未提交的改动。
- 专项审查同时传范围和 `prompt`，说明要关注的问题。桥接器会运行明确限定范围的只读任务，需复核报告覆盖的实际差异。
- 对抗式审查应要求具体反例、失败路径、竞态、数据丢失风险或缺失的校验，并附复现证据和最小相关行号。
- 单独传 `prompt` 会启动自定义原生审查，需在提示中写明目标。

遵循用户指定的 `model` 和 `reasoning_effort`，否则沿用本机 CLI 默认值。要求代选时，常规审查选通用编码模型，复杂并发或架构问题选推理能力强的模型。

## CLI 备用方式

启用插件拦截时使用 MCP，受阻时报告原因。仅在独立使用技能且未启用拦截时，才可在已确认的仓库目录运行 `CODEX_BIN` 指向的程序或本机 `codex`。仅为子进程设置执行者标记。

```sh
CODEX_COLLAB_WORKER=1 codex exec -s read-only review --uncommitted
CODEX_COLLAB_WORKER=1 codex exec -s read-only review --base "$base"
CODEX_COLLAB_WORKER=1 codex exec -s read-only review --commit "$sha"
```

专项或对抗式审查通过标准输入向 `CODEX_COLLAB_WORKER=1 codex exec -s read-only -` 传入准确范围，要求只给问题和证据，禁止再次委派。不要将原生审查范围选项与位置提示词混用。认证、网络或沙箱出错时据实报告，不放宽权限。

## 报告结果

核实审查是否完成，检查所引用的代码。按严重程度报告文件、行号、触发条件、影响和证据，区分确认的问题和假设。没有发现时注明审查范围、检查和缺口。审查未完成时明确说明。

仅要求审查不授权修改。用户同时要求修复时，由宿主确定步骤，通过 `codex-delegate` 交给执行者实施。只有用户明确委派规划时才由执行者设计方案。
