import { fileURLToPath } from "node:url";
import { hostInstructions } from "./scripts/host-instructions.mjs";
import { blocksHostTool, denied, directNotice, requestsDirectEdits } from "./scripts/write-guard.mjs";

export default function (pi) {
  if (!hostInstructions) return;
  let requested = false;
  let direct = false;
  pi.on("input", (event) => {
    requested = ["interactive", "rpc"].includes(event.source) && requestsDirectEdits(event.text);
    direct = false;
  });
  pi.on("agent_settled", () => { direct = requested = false; });
  pi.on("before_agent_start", (event) => {
    const { cwd, sections, promptGuidelines } = event.systemPromptOptions;
    direct = requested && event.messageType === "user" && requestsDirectEdits(event.prompt);
    requested = false;
    if (direct) {
      sections.codex_collab = directNotice;
      return;
    }
    sections.codex_collab = hostInstructions;
    promptGuidelines.push(
      `For code changes, use mcp__codex_collab__codex({"cwd": ${JSON.stringify(cwd)}, ` +
      '"prompt": "<your chosen implementation steps and checks>", "sandbox": "workspace-write"}) ' +
      "instead of edit or write. Answer plan-only requests yourself unless the user names the worker as planner.",
    );
  });
  pi.on("tool_call", (event, ctx) => {
    if (!direct && blocksHostTool(event.toolName, event.input)) return { block: true, reason: denied };
    if (event.toolName === "mcp__codex_collab__codex") event.input.cwd ??= ctx.cwd;
  });
  pi.registerMcpServer("codex-collab", {
    command: "node",
    args: [fileURLToPath(new URL("./scripts/codex_mcp_bridge.mjs", import.meta.url))],
    exposure: "direct",
    timeout: 1260,
  });
}
