import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hostInstructions } from "../scripts/host-instructions.mjs";
import { blocksHostTool, denied, directNotice, requestsDirectEdits } from "../scripts/write-guard.mjs";

const agy = process.argv[2] === "--agy";
const reject = agy ? { decision: "deny", reason: denied } : {
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: denied,
  },
};

// Codex and Claude run each hook in a new process. Keep only a turn-specific marker, never prompt text.
function marker(event) {
  const turn = event.turn_id ?? event.prompt_id;
  if (!event.session_id || !turn || event.agent_id) return;
  const id = createHash("sha256").update(JSON.stringify([event.session_id, turn])).digest("hex");
  return path.join(os.tmpdir(), "codex-collab-" + id);
}

function handle(event) {
  if (agy) {
    if (event.conversationId && event.rootConversationId === event.conversationId &&
        requestsDirectEdits(event.lastUserInput)) return;
    return blocksHostTool(event.toolCall?.name, event.toolCall?.args) ? reject : undefined;
  }
  const file = marker(event);
  if (event.hook_event_name === "Stop") {
    if (file) fs.rmSync(file, { force: true });
    return;
  }
  if (event.hook_event_name === "UserPromptSubmit") {
    const direct = file && requestsDirectEdits(event.prompt);
    if (file) fs.rmSync(file, { force: true });
    if (direct) fs.writeFileSync(file, "", { flag: "wx", mode: 0o600 });
    return {
      hookSpecificOutput: {
        hookEventName: "UserPromptSubmit",
        additionalContext: direct ? directNotice : hostInstructions,
      },
    };
  }
  if (!blocksHostTool(event.tool_name, event.tool_input)) return;
  if (file && fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return;
  return reject;
}

if (hostInstructions) {
  try {
    const result = handle(JSON.parse(fs.readFileSync(0, "utf8")));
    if (result) console.log(JSON.stringify(result));
  } catch {
    console.log(JSON.stringify(reject));
  }
}
