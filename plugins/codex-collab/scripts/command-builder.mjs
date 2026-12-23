import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BRIDGE_CWD = process.cwd();
const planningOption = {
  type: "boolean",
  default: false,
  description:
    "Default false. Never enable for a general request like '先给我方案'. Only enable when the user " +
    "explicitly assigns planning to the plugin's Codex this turn. Use read-only for a plan alone.",
};

const delegationRule =
  "You, the calling agent, own the plan. Send the absolute project cwd. Use read-only for evidence. " +
  "For authorized changes, send your steps and workspace-write instead of using local edit tools. " +
  "Do not call this tool for a plan you should produce yourself.";

export const TOOLS = [
  {
    name: "codex",
    description: "Implement planned changes and run tests. " + delegationRule,
    inputSchema: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "Supply the chosen fix, scope, constraints and checks, or a specific read-only question.",
        },
        allow_planning: planningOption,
        cwd: {
          type: "string",
          minLength: 1,
          description:
            "Required for edits. Use the absolute project directory from your context. Relative paths " +
            "start at the bridge launch directory.",
        },
        model: {
          type: "string",
          description: "Optional model override. Defaults to the local CLI configuration.",
        },
        reasoning_effort: {
          type: "string",
          enum: ["low", "medium", "high", "xhigh", "max", "ultra"],
          description: "Optional reasoning effort override.",
        },
        images: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional local images to attach (-i <FILE>) for visual/UI tasks. " +
            "Relative paths start at this call's working directory.",
        },
        sandbox: {
          type: "string",
          enum: ["read-only", "workspace-write", "danger-full-access"],
          description: "Sandbox mode (defaults to 'read-only').",
        },
        "approval-policy": {
          type: "string",
          enum: ["on-request", "never"],
          description: "Optional approval policy override.",
        },
        config: {
          type: "object",
          additionalProperties: true,
          description:
            "Extra CLI overrides. Use dedicated fields for sandbox, approval, model and effort.",
        },
      },
      required: ["prompt"],
      additionalProperties: false,
    },
  },
  {
    name: "codex-reply",
    description: "Continue a Codex session by threadId. " + delegationRule,
    inputSchema: {
      type: "object",
      properties: {
        threadId: {
          type: "string",
          description: "Required session ID returned by a previous codex call.",
        },
        conversationId: {
          type: "string",
          description: "Deprecated alias for threadId.",
        },
        prompt: {
          type: "string",
          description: "Supply your next steps or specific question. Resolve changes of approach yourself.",
        },
        allow_planning: planningOption,
        cwd: {
          type: "string",
          minLength: 1,
          description:
            "Pass the absolute project directory for edits unless already selected in this thread. " +
            "Only read-only calls fall back to the bridge launch directory.",
        },
        sandbox: {
          type: "string",
          enum: ["read-only", "workspace-write"],
          description: "Defaults to read-only on every reply. Request write access explicitly.",
        },
        model: {
          type: "string",
          description: "Optional model override for this turn.",
        },
        reasoning_effort: {
          type: "string",
          enum: ["low", "medium", "high", "xhigh", "max", "ultra"],
          description: "Optional reasoning effort override.",
        },
        images: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional local images to attach (-i <FILE>). Relative paths start at this turn's working directory.",
        },
      },
      // OpenCode renders top-level anyOf as unknown. validate() checks the ID or its legacy alias.
      required: ["prompt"],
      additionalProperties: false,
    },
  },
  {
    name: "codex-review",
    description:
      "Request findings, not an implementation plan. The calling agent plans any fixes. Review a Git repository " +
      "with at most one scope (uncommitted, base, commit). Defaults to uncommitted when no scope or prompt is set.",
    inputSchema: {
      type: "object",
      properties: {
        cwd: {
          type: "string",
          minLength: 1,
          description:
            "Required existing directory of the target Git repository. " +
            "Relative paths start at the bridge launch directory.",
        },
        uncommitted: {
          type: "boolean",
          description: "Review staged, unstaged, and untracked changes.",
        },
        base: {
          type: "string",
          description: "Review changes against the given base branch (e.g. 'main').",
        },
        commit: {
          type: "string",
          description: "Review changes introduced by a specific commit SHA.",
        },
        title: {
          type: "string",
          description: "Optional title to display in the review summary.",
        },
        prompt: {
          type: "string",
          description:
            "Optional instructions. Combined with a scope, runs a read-only task on that scope.",
        },
        model: {
          type: "string",
          description: "Optional model override. Defaults to ~/.codex/config.toml.",
        },
        reasoning_effort: {
          type: "string",
          enum: ["low", "medium", "high", "xhigh", "max", "ultra"],
          description: "Optional reasoning effort override.",
        },
      },
      required: ["cwd"],
      additionalProperties: false,
    },
  },
];

export function expandHome(rawPath) {
  if (!rawPath) return rawPath;
  if (rawPath === "~") return os.homedir();
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return path.join(os.homedir(), rawPath.slice(2));
  }
  return rawPath;
}

function formatTomlValue(value) {
  if (value === null || (typeof value === "number" && !Number.isFinite(value))) {
    throw new Error("Expected a TOML-compatible config value");
  }
  if (Array.isArray(value)) return "[" + value.map(formatTomlValue).join(", ") + "]";
  if (typeof value === "object") {
    const pairs = Object.entries(value).map(
      ([key, v]) => JSON.stringify(key) + " = " + formatTomlValue(v),
    );
    return "{ " + pairs.join(", ") + " }";
  }
  return JSON.stringify(value);
}

function appendCommonOverrides(argv, args) {
  if (args.model) argv.push("-m", args.model);
  const overrides = { ...args.config };
  if (args.reasoning_effort) overrides.model_reasoning_effort = args.reasoning_effort;
  if (args["approval-policy"]) overrides.approval_policy = args["approval-policy"];
  for (const [key, value] of Object.entries(overrides)) {
    argv.push("-c", key + "=" + formatTomlValue(value));
  }
}

function resolveWorkingDirectory(rawCwd = BRIDGE_CWD) {
  const cwd = path.resolve(BRIDGE_CWD, expandHome(rawCwd));
  if (!fs.statSync(cwd).isDirectory()) {
    throw new Error(`Not a directory: ${cwd}`);
  }
  fs.accessSync(cwd, fs.constants.X_OK);
  return cwd;
}

const scopes = ["uncommitted", "base", "commit"];
const nonEmpty = (value) => typeof value === "string" && value.trim() && !value.includes("\0");

export function validate(name, args) {
  const schema = TOOLS.find((tool) => tool.name === name)?.inputSchema;
  if (!schema) throw new Error("Unknown tool: " + name);
  if (!args || typeof args !== "object" || Array.isArray(args))
    throw new Error("Expected arguments object");
  for (const key of schema.required) {
    if (!Object.hasOwn(args, key)) throw new Error("Missing required parameter: " + key);
  }
  for (const [key, value] of Object.entries(args)) {
    const spec = schema.properties[key];
    if (
      !Object.hasOwn(schema.properties, key) ||
      (spec.type === "string" && !nonEmpty(value)) ||
      (spec.type === "boolean" && typeof value !== "boolean") ||
      (spec.type === "array" && (!Array.isArray(value) || !value.every(nonEmpty))) ||
      (spec.type === "object" && (!value || typeof value !== "object" || Array.isArray(value))) ||
      (spec.enum && !spec.enum.includes(value))
    ) {
      throw new Error("Invalid parameter: " + key);
    }
    if (
      ["threadId", "conversationId", "model", "base", "commit", "title"].includes(key) &&
      value.startsWith("-")
    ) {
      throw new Error("Unexpected option in " + key);
    }
  }
  if (name === "codex-reply") {
    if (!args.threadId && !args.conversationId) throw new Error("Missing required parameter: threadId");
    if (args.threadId && args.conversationId && args.threadId !== args.conversationId) {
      throw new Error("Conflicting threadId and conversationId");
    }
  }
  if (scopes.filter((key) => args[key]).length > 1) {
    throw new Error("Choose only one review scope: uncommitted, base or commit.");
  }
  for (const key of Object.keys(args.config ?? {})) {
    if (
      !/^[\w-]+(?:\.[\w-]+)*$/.test(key) ||
      /^(sandbox_mode|approval_policy|model|model_reasoning_effort)$/.test(key)
    ) {
      throw new Error("Invalid config key or duplicate of a dedicated option: " + key);
    }
  }
}

function reviewPrompt(scope, args) {
  const target =
    scope === "base"
      ? "only the branch diff from the merge base of HEAD and " + JSON.stringify(args.base) + " to HEAD"
      : scope === "commit"
        ? "only the changes introduced by commit " + JSON.stringify(args.commit)
        : "only staged, unstaged, and untracked changes in the working tree";
  return [
    "Perform a read-only Git code review of " + target + ".",
    "Verify the target first. If unavailable, report that and stop. Do not edit files.",
    "Include paths and lines, ordered by severity.",
    args.title && "Title: " + args.title,
    args.prompt,
  ]
    .filter(Boolean)
    .join("\n");
}

export function buildCommand(name, args) {
  if (args.sandbox && args.sandbox !== "read-only" && !args.cwd) {
    throw new Error("No edits made. Retry with cwd set to the absolute project directory and the same steps.");
  }
  let cwd;
  try {
    cwd = resolveWorkingDirectory(args.cwd);
  } catch (err) {
    throw new Error("Invalid cwd: " + err.message);
  }
  const scope = scopes.find((key) => args[key]);
  const review = name === "codex-review";
  const nativeReview = review && !(scope && args.prompt);
  let prompt = args.prompt;
  if (review && !nativeReview) prompt = reviewPrompt(scope, args);
  if (prompt) {
    const instructions = ["You are the Codex Collab worker. Do not delegate or start another Codex session."];
    if (review) {
      instructions.push("Report findings and evidence only, with no implementation plan. Do not edit files.");
    } else if (args.allow_planning) {
      instructions.push("The user delegated planning to you for this turn only.");
    } else {
      instructions.push(
        "The calling agent owns the implementation plan this turn. Do not produce a plan or alternative design.",
        "Carry out the supplied steps or answer the specific question. If a design decision is missing " +
          "or the approach is blocked, return the evidence and blocker to the calling agent.",
      );
    }
    if (args.sandbox === "workspace-write") {
      instructions.push("Run the requested checks and report changes, results and any blockers.");
    }
    prompt = [...instructions, prompt].join("\n\n");
  }
  const argv = ["exec", "-s", args.sandbox ?? "read-only"];
  if (nativeReview) argv.push("review");
  else if (name === "codex-reply") argv.push("resume");
  else argv.push("-C", cwd);
  argv.push("--json");
  if (!review) argv.push("--skip-git-repo-check");
  appendCommonOverrides(argv, args);
  for (const image of args.images ?? []) {
    const file = path.resolve(cwd, expandHome(image));
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile())
      throw new Error("Image file not found: " + file);
    argv.push("-i", file);
  }
  if (name === "codex-reply") argv.push(args.threadId ?? args.conversationId);
  if (nativeReview) {
    if (args.base) argv.push("--base", args.base);
    else if (args.commit) argv.push("--commit", args.commit);
    else if (!prompt) argv.push("--uncommitted");
    if (args.title) argv.push("--title", args.title);
  }
  if (prompt) argv.push("-");
  return { cwd, argv, prompt };
}
