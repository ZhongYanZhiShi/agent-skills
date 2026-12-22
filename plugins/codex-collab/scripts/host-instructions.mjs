import { readFileSync } from "node:fs";

export const hostInstructions = process.env.CODEX_COLLAB_WORKER === "1"
  ? undefined
  : readFileSync(new URL("../rules/AGENTS.md", import.meta.url), "utf8").trim();
