import { fileURLToPath } from "node:url";

export default function (pi) {
  pi.registerMcpServer("codex-collab", {
    command: "node",
    args: [fileURLToPath(new URL("./scripts/codex_mcp_bridge.mjs", import.meta.url))],
  });
}
