import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Plugin } from "@opencode/plugin";

export default Plugin.define({
  id: "codex-collab",
  async setup(ctx) {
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
        command: ["node", fileURLToPath(new URL("./scripts/codex_mcp_bridge.mjs", import.meta.url))],
      });
    });
  },
});
