import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Plugin } from "@opencode/plugin";
import { hostInstructions } from "./scripts/host-instructions.mjs";
import { blocksHostTool, denied, directNotice, requestsDirectEdits } from "./scripts/write-guard.mjs";

const workerTool = "codex-collab_codex";

export default Plugin.define({
  id: "codex-collab",
  async setup(ctx) {
    if (!hostInstructions) return;
    const direct = new Set();
    await ctx.session.hook("prompt", (event) => {
      direct.delete(event.sessionID);
      event.metadata = { ...event.metadata, codexCollabDirect: requestsDirectEdits(event.prompt.text) };
    });
    await ctx.session.hook("context", ({ system, tools, messages, sessionID }) => {
      const user = messages.findLast((message) => message.role === "user");
      if (sessionID && user?.metadata?.codexCollabDirect === true) {
        direct.add(sessionID);
        system.push({ type: "text", text: directNotice });
        return;
      }
      direct.delete(sessionID);
      for (const name of ["edit", "write", "apply_patch", "subagent"]) delete tools[name];
      system.push({
        type: "text",
        text: tools[workerTool]
          ? `Use ${workerTool} to implement and test your plan. Host edits and shell writes are blocked.`
          : hostInstructions,
      });
    });
    await ctx.tool.hook("execute.before", async (event) => {
      if (!direct.has(event.sessionID) && blocksHostTool(event.tool, event.input)) throw new Error(denied);
      if (event.tool === workerTool && event.input.cwd === undefined) {
        const session = await ctx.session.get({ sessionID: event.sessionID });
        event.input.cwd = session.location.directory;
      }
    });
    const skills = await Promise.all(["codex-delegate", "codex-review"].map(async (id) => {
      const path = fileURLToPath(new URL(`./skills/${id}/SKILL.md`, import.meta.url));
      const source = (await readFile(path, "utf8")).replace(/\r\n/g, "\n");
      const end = source.indexOf("\n---\n", 4);
      if (end < 0) throw new Error(`Missing skill front matter: ${path}`);
      const description = source.slice(4, end).split("description: >-")[1]?.trim().replace(/\s+/g, " ");
      if (!description) throw new Error(`Missing skill description: ${path}`);
      return { id, name: id, description, path, content: source.slice(end + 5).trim() };
    }));
    await ctx.skill.transform((editor) => {
      for (const skill of skills) if (!editor.get(skill.id)) editor.add(skill);
    });
    await ctx.mcp.transform((editor) => {
      if (!editor.get("codex-collab")) editor.set("codex-collab", {
        type: "local",
        codemode: false,
        command: ["node", fileURLToPath(new URL("./scripts/codex_mcp_bridge.mjs", import.meta.url))],
      });
    });
  },
});
