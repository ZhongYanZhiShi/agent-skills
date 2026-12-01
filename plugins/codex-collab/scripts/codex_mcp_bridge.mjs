#!/usr/bin/env node
/**
 * Minimal zero-dependency stdio MCP server bridging to the local Codex CLI.
 * Works identically on macOS, Windows, and Linux using only Node.js built-ins.
 */

import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const IS_WINDOWS = process.platform === "win32";
const BRIDGE_CWD = process.cwd();

const CODEX_DESKTOP_BIN =
  "/Applications/Codex.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";
const PROTOCOL_VERSION = "2024-11-05";
const SERVER_INFO = { name: "codex-cli-bridge", version: "1.0.0" };
const TIMEOUT_MS =
  (Number.parseInt(process.env.CODEX_MCP_TIMEOUT_SEC || "1200", 10) || 1200) * 1000;

let cachedResolution = null;

export const TOOLS = [
  {
    name: "codex",
    description:
      "Run a new Codex session using the local Codex CLI " +
      "(supports gpt-6.2-sol, gpt-6.2-astra, etc. per ~/.codex/config.toml).",
    inputSchema: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "The initial prompt/instructions for Codex.",
        },
        cwd: {
          type: "string",
          minLength: 1,
          description:
            "Existing working directory. Relative paths start at the bridge launch directory, " +
            "which is also the default.",
        },
        model: {
          type: "string",
          description:
            "Optional model override (e.g. 'gpt-6.2-sol', 'gpt-6.2-astra', " +
            "'gpt-6.1-terra'). Defaults to ~/.codex/config.toml.",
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
          description: "Optional key-value overrides passed as -c key=value.",
        },
      },
      required: ["prompt"],
      additionalProperties: false,
    },
  },
  {
    name: "codex-reply",
    description: "Continue an existing Codex session by threadId and follow-up prompt.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: {
          type: "string",
          description: "The threadId returned by a previous codex call.",
        },
        conversationId: {
          type: "string",
          description: "Deprecated alias for threadId.",
        },
        prompt: {
          type: "string",
          description: "The follow-up prompt to continue the Codex session.",
        },
        cwd: {
          type: "string",
          minLength: 1,
          description:
            "Existing working directory for this turn. Relative paths start at the bridge launch " +
            "directory, which is also the default. Pass cwd again to use the original project.",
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
      required: ["prompt"],
      additionalProperties: false,
    },
  },
  {
    name: "codex-review",
    description:
      "Run a non-interactive code review with Codex against a Git repository " +
      "(uncommitted changes, branch diff, commit, or custom/adversarial prompt).",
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
          description: "Optional custom or adversarial review instructions.",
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

function expandHome(rawPath) {
  if (!rawPath) return rawPath;
  if (rawPath === "~") return os.homedir();
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return path.join(os.homedir(), rawPath.slice(2));
  }
  return rawPath;
}

function isUsableFile(filePath, isWin = IS_WINDOWS) {
  if (!filePath) return false;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (!isWin) {
      fs.accessSync(filePath, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function findAllInPath(commandName, env = process.env, platform = process.platform) {
  const pathEnv = env.PATH || env.Path || "";
  if (!pathEnv) return [];
  const isWin = platform === "win32";
  const dirs = pathEnv.split(isWin ? ";" : ":").filter(Boolean);
  // Prefer native .exe over .cmd/.bat shims on Windows.
  const exts = isWin ? [".exe", ".cmd", ".bat", ".com", ""] : [""];
  const found = [];
  for (const rawDir of dirs) {
    const dir = rawDir.replace(/^"+|"+$/g, "");
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, `${commandName}${ext}`);
      if (isUsableFile(candidate, isWin)) {
        found.push(candidate);
      }
    }
  }
  return found;
}

function listStandaloneReleaseBins(home, isWin) {
  const releasesDir = path.join(home, ".codex", "packages", "standalone", "releases");
  const binName = isWin ? "codex.exe" : "codex";
  try {
    const entries = fs
      .readdirSync(releasesDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    return entries.map((name) => path.join(releasesDir, name, "bin", binName));
  } catch {
    return [];
  }
}

function listWindowsAppCodexBins(env) {
  const programFiles = env.ProgramFiles || "C:\\Program Files";
  const windowsAppsDir = path.join(programFiles, "WindowsApps");
  try {
    const entries = fs
      .readdirSync(windowsAppsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^OpenAI\.Codex_/i.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    return entries.map((name) => path.join(windowsAppsDir, name, "app", "resources", "codex.exe"));
  } catch {
    return [];
  }
}

function probeCodexCandidate(candidate, isWin) {
  const opts = {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: 5000,
    windowsHide: true,
  };
  let res;
  if (isWin && /\.(cmd|bat)$/i.test(candidate)) {
    const comspec = process.env.ComSpec || "cmd.exe";
    const commandLine = `${quoteWinCmdArg(candidate)} --version`;
    res = spawnSync(comspec, ["/d", "/s", "/c", `"${commandLine}"`], {
      ...opts,
      windowsVerbatimArguments: true,
    });
  } else {
    res = spawnSync(candidate, ["--version"], opts);
  }
  return res.status === 0;
}

export function resolveCodexBin(
  env = process.env,
  platform = process.platform,
  { verify = true } = {},
) {
  const isWin = platform === "win32";
  const cacheKey = verify
    ? `${platform}\0${env.CODEX_BIN || ""}\0${env.PATH || env.Path || ""}`
    : null;
  if (
    cacheKey &&
    cachedResolution &&
    cachedResolution.key === cacheKey &&
    isUsableFile(cachedResolution.bin, isWin)
  ) {
    return cachedResolution.bin;
  }

  const rawCandidates = [];
  if (env.CODEX_BIN) {
    rawCandidates.push(expandHome(env.CODEX_BIN));
  }

  rawCandidates.push(...findAllInPath("codex", env, platform));

  const home = os.homedir();
  if (isWin) {
    if (env.LOCALAPPDATA) {
      rawCandidates.push(
        path.join(env.LOCALAPPDATA, "Programs", "OpenAI", "Codex", "bin", "codex.exe"),
      );
    }
    rawCandidates.push(
      path.join(home, ".local", "bin", "codex.exe"),
      path.join(home, ".local", "bin", "codex.cmd"),
      path.join(home, ".codex", "bin", "codex.exe"),
      path.join(home, ".codex", "bin", "codex.cmd"),
      path.join(home, ".codex", "packages", "standalone", "current", "bin", "codex.exe"),
      ...listStandaloneReleaseBins(home, true),
      path.join(home, "scoop", "shims", "codex.exe"),
      path.join(home, "scoop", "shims", "codex.cmd"),
      path.join(home, ".cargo", "bin", "codex.exe"),
    );
    if (env.APPDATA) {
      rawCandidates.push(
        path.join(env.APPDATA, "npm", "codex.cmd"),
        path.join(env.APPDATA, "npm", "codex.exe"),
      );
    }
    if (env.LOCALAPPDATA) {
      rawCandidates.push(
        path.join(env.LOCALAPPDATA, "Programs", "codex", "codex.exe"),
        path.join(env.LOCALAPPDATA, "Programs", "Codex", "codex.exe"),
      );
    }
    rawCandidates.push(...listWindowsAppCodexBins(env));
  } else {
    rawCandidates.push(
      path.join(home, ".local", "bin", "codex"),
      path.join(home, ".codex", "bin", "codex"),
      path.join(home, ".codex", "packages", "standalone", "current", "bin", "codex"),
      ...listStandaloneReleaseBins(home, false),
      "/opt/homebrew/bin/codex",
      "/usr/local/bin/codex",
    );
    if (platform === "darwin") {
      rawCandidates.push(CODEX_DESKTOP_BIN);
    }
  }

  const seen = new Set();
  const usable = [];
  for (const candidate of rawCandidates) {
    if (!candidate) continue;
    const key = isWin ? candidate.toLowerCase() : candidate;
    if (seen.has(key)) continue;
    seen.add(key);
    if (isUsableFile(candidate, isWin)) {
      usable.push(candidate);
    }
  }

  if (usable.length === 0) {
    return isWin ? "codex.exe" : "codex";
  }

  let selected = usable[0];
  if (verify) {
    for (const candidate of usable) {
      if (probeCodexCandidate(candidate, isWin)) {
        selected = candidate;
        break;
      }
    }
    cachedResolution = { key: cacheKey, bin: selected };
  }
  return selected;
}

function sendJson(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function sendResult(reqId, result) {
  sendJson({ jsonrpc: "2.0", id: reqId, result });
}

function sendError(reqId, code, message) {
  sendJson({ jsonrpc: "2.0", id: reqId, error: { code, message } });
}

function formatTomlValue(val) {
  if (typeof val === "boolean") {
    return val ? "true" : "false";
  }
  if (typeof val === "number" && Number.isFinite(val)) {
    return String(val);
  }
  return JSON.stringify(val);
}

function appendCommonOverrides(cmdArgs, args) {
  if (args.model) {
    cmdArgs.push("-m", String(args.model));
  }
  if (args.reasoning_effort) {
    cmdArgs.push("-c", `model_reasoning_effort=${formatTomlValue(String(args.reasoning_effort))}`);
  }
  if (args["approval-policy"]) {
    cmdArgs.push("-c", `approval_policy=${formatTomlValue(String(args["approval-policy"]))}`);
  }
  if (args.config && typeof args.config === "object" && !Array.isArray(args.config)) {
    for (const [k, v] of Object.entries(args.config)) {
      cmdArgs.push("-c", `${k}=${formatTomlValue(v)}`);
    }
  }
}

function appendImageArgs(cmdArgs, args, cwd) {
  const images = args.images;
  if (!images || images.length === 0) {
    return null;
  }
  if (!Array.isArray(images)) {
    return {
      isError: true,
      content: [{ type: "text", text: "Parameter 'images' must be an array of file paths." }],
    };
  }
  for (const rawPath of images) {
    const imagePath = path.resolve(cwd, expandHome(String(rawPath)));
    let exists = false;
    try {
      exists = fs.statSync(imagePath).isFile();
    } catch {
      exists = false;
    }
    if (!exists) {
      return {
        isError: true,
        content: [{ type: "text", text: `Image file not found: ${imagePath}` }],
      };
    }
    cmdArgs.push("-i", imagePath);
  }
  return null;
}

function quoteWinCmdArg(arg) {
  const str = String(arg);
  if (str.length === 0) return '""';
  // Escape backslashes before quotes and double-quote arguments for cmd.exe /d /s /c.
  const escaped = str.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1");
  return `"${escaped}"`;
}

function spawnCodexProcess(codexBin, cmdArgs, cwd) {
  const spawnOptions = {
    cwd,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  };

  if (IS_WINDOWS && /\.(cmd|bat)$/i.test(codexBin)) {
    const comspec = process.env.ComSpec || "cmd.exe";
    const commandLine = [quoteWinCmdArg(codexBin), ...cmdArgs.map(quoteWinCmdArg)].join(" ");
    return spawn(comspec, ["/d", "/s", "/c", `"${commandLine}"`], {
      ...spawnOptions,
      windowsVerbatimArguments: true,
    });
  }

  return spawn(codexBin, cmdArgs, spawnOptions);
}

const WINDOWS_RUNNER_PIPE_TIMEOUT = /timed out after \d+ms connecting runner pipe-in/i;

function windowsReviewRunnerError(detail) {
  return {
    isError: true,
    content: [{ type: "text", text: `Codex could not start the Windows sandbox runner: ${detail}. Repository review did not complete. Retry the review from your signed-in Windows desktop session.` }],
  };
}

async function checkWindowsSshReviewRunner(codexBin, cwd) {
  if (!IS_WINDOWS || !process.env.SSH_CONNECTION) return null;
  // Preserve the configured sandbox and managed requirements. This probe only starts a shell.
  const args = ["sandbox", "--include-managed-config", "--permission-profile", ":read-only",
                "--", "cmd.exe", "/d", "/c", "exit 0"];
  const child = spawnCodexProcess(codexBin, args, cwd);
  let diagnostics = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8");
    stream.on("data", (text) => { diagnostics = (diagnostics + text).slice(-8192); });
  }
  child.stdin.end();
  return new Promise((resolve) => {
    // Older CLIs may not support this probe. Let the real review handle those versions.
    const timer = setTimeout(() => {
      child.kill();
      resolve(windowsReviewRunnerError("the read-only startup check timed out after 30s"));
    }, 30_000);
    child.once("error", () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      const timeout = diagnostics.match(WINDOWS_RUNNER_PIPE_TIMEOUT);
      if (code && timeout) resolve(windowsReviewRunnerError(timeout[0]));
      else if ((code >>> 0) === 0xc0000142) resolve(windowsReviewRunnerError("Windows initialization failed (0xC0000142)"));
      else resolve(null);
    });
  });
}

function resolveWorkingDirectory(rawCwd = BRIDGE_CWD) {
  if (typeof rawCwd !== "string" || !rawCwd) {
    throw new Error(`Expected a non-empty path string (base directory: ${BRIDGE_CWD}).`);
  }
  const cwd = path.resolve(BRIDGE_CWD, expandHome(rawCwd));
  if (!fs.statSync(cwd).isDirectory()) {
    throw new Error(`Not a directory: ${cwd}`);
  }
  fs.accessSync(cwd, fs.constants.X_OK);
  return cwd;
}

function runCodexSubprocess(codexBin, baseArgs, promptStdin, cwd) {
  const outPath = path.join(
    os.tmpdir(),
    `codex-mcp-${process.pid}-${crypto.randomBytes(6).toString("hex")}.txt`,
  );

  const fullArgs = [...baseArgs];
  const jsonIdx = fullArgs.indexOf("--json");
  if (jsonIdx !== -1) {
    fullArgs.splice(jsonIdx + 1, 0, "-o", outPath);
  } else if (fullArgs.length > 0 && fullArgs[fullArgs.length - 1] === "-") {
    fullArgs.splice(fullArgs.length - 1, 0, "-o", outPath);
  } else {
    fullArgs.push("-o", outPath);
  }

  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const cleanup = () => {
      try {
        fs.unlinkSync(outPath);
      } catch {
        // Ignore missing temp file.
      }
    };

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      resolve(result);
    };

    let proc;
    try {
      proc = spawnCodexProcess(codexBin, fullArgs, cwd);
    } catch (exc) {
      finish({
        isError: true,
        content: [{ type: "text", text: `Failed to execute Codex CLI: ${exc.message || exc}` }],
      });
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        proc.kill("SIGTERM");
      } catch {
        // Ignore kill failures.
      }
      setTimeout(() => {
        try {
          proc.kill("SIGKILL");
        } catch {
          // Ignore kill failures.
        }
      }, 2000).unref();
    }, TIMEOUT_MS);

    proc.stdout.setEncoding("utf8");
    proc.stderr.setEncoding("utf8");
    proc.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    proc.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    proc.on("error", (err) => {
      finish({
        isError: true,
        content: [{ type: "text", text: `Failed to execute Codex CLI: ${err.message || err}` }],
      });
    });

    proc.on("close", (code) => {
      if (timedOut) {
        finish({
          isError: true,
          content: [
            {
              type: "text",
              text: `Codex command timed out after ${Math.round(TIMEOUT_MS / 1000)}s.`,
            },
          ],
        });
        return;
      }

      let threadId = null;
      const eventErrors = [];
      let lastAgentMsg = null;

      for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let ev;
        try {
          ev = JSON.parse(trimmed);
        } catch {
          continue;
        }
        if (!ev || typeof ev !== "object" || Array.isArray(ev)) continue;
        const evType = ev.type || "";
        if (evType === "thread.started") {
          threadId = ev.thread_id || ev.threadId || threadId;
        } else if (evType === "error") {
          eventErrors.push(ev.message || JSON.stringify(ev));
        } else if (evType === "turn.failed") {
          const err = ev.error;
          if (err && typeof err === "object") {
            eventErrors.push(err.message || JSON.stringify(err));
          } else if (err) {
            eventErrors.push(String(err));
          }
        } else if (evType === "item.completed") {
          const item = ev.item;
          if (item && typeof item === "object" && item.type === "agent_message" && item.text) {
            lastAgentMsg = item.text;
          }
        }
      }

      let outputText = "";
      try {
        if (fs.existsSync(outPath)) {
          outputText = fs.readFileSync(outPath, "utf8").trim();
        }
      } catch {
        // Ignore read error and fall back to JSONL event text.
      }

      if (!outputText && lastAgentMsg) {
        outputText = String(lastAgentMsg).trim();
      }

      if (code !== 0 || (!outputText && eventErrors.length > 0)) {
        const errParts = [];
        if (eventErrors.length > 0) errParts.push(eventErrors.join("\n"));
        if (stderr.trim()) errParts.push(stderr.trim());
        if (outputText) errParts.push(outputText);
        const errMsg = errParts.join("\n").trim() || `codex exited with code ${code}`;
        finish({
          isError: true,
          content: [{ type: "text", text: errMsg }],
          structuredContent: { threadId, error: errMsg },
        });
        return;
      }

      const resultText = outputText || "(Codex returned no text output.)";
      const display = threadId ? `${resultText}\n\n[codex threadId: ${threadId}]` : resultText;
      finish({
        content: [{ type: "text", text: display }],
        structuredContent: { threadId, content: resultText },
      });
    });

    proc.stdin.on("error", () => {
      // Ignore EPIPE if child exits early.
    });
    if (promptStdin !== null && promptStdin !== undefined) {
      proc.stdin.end(String(promptStdin), "utf8");
    } else {
      proc.stdin.end();
    }
  });
}

async function handleToolCall(name, rawArgs) {
  const args = rawArgs && typeof rawArgs === "object" ? rawArgs : {};
  if (!["codex", "codex-reply", "codex-review"].includes(name)) {
    return { isError: true, content: [{ type: "text", text: `Unknown tool: ${name}` }] };
  }
  if (name === "codex-review" && args.cwd === undefined) {
    return { isError: true, content: [{ type: "text", text: "Missing required parameter: cwd" }] };
  }
  let cwd;
  try {
    cwd = resolveWorkingDirectory(args.cwd);
  } catch (err) {
    return { isError: true, content: [{ type: "text", text: `Invalid cwd: ${err.message}` }] };
  }

  if (name === "codex") {
    const prompt = args.prompt;
    if (!prompt) {
      return {
        isError: true,
        content: [{ type: "text", text: "Missing required parameter: prompt" }],
      };
    }
    const sandbox = args.sandbox || "read-only";
    const cmdArgs = ["exec", "--json", "--skip-git-repo-check", "-s", String(sandbox), "-C", cwd];
    appendCommonOverrides(cmdArgs, args);
    const imgErr = appendImageArgs(cmdArgs, args, cwd);
    if (imgErr) return imgErr;
    cmdArgs.push("-");
    return runCodexSubprocess(resolveCodexBin(), cmdArgs, prompt, cwd);
  }

  if (name === "codex-reply") {
    const threadId = args.threadId || args.conversationId;
    const prompt = args.prompt;
    if (!threadId || !prompt) {
      return {
        isError: true,
        content: [{ type: "text", text: "Missing required parameters: threadId and prompt" }],
      };
    }
    const cmdArgs = ["exec", "resume", "--json", "--skip-git-repo-check"];
    appendCommonOverrides(cmdArgs, args);
    const imgErr = appendImageArgs(cmdArgs, args, cwd);
    if (imgErr) return imgErr;
    cmdArgs.push(String(threadId), "-");
    return runCodexSubprocess(resolveCodexBin(), cmdArgs, prompt, cwd);
  }

  const codexBin = resolveCodexBin();
  if (!args.prompt || args.uncommitted || args.base || args.commit) {
    const failure = await checkWindowsSshReviewRunner(codexBin, cwd);
    if (failure) return failure;
  }
  const cmdArgs = ["exec", "review", "--json"];
  appendCommonOverrides(cmdArgs, args);

  let hasScope = false;
  if (args.uncommitted) {
    cmdArgs.push("--uncommitted");
    hasScope = true;
  }
  if (args.base) {
    cmdArgs.push("--base", String(args.base));
    hasScope = true;
  }
  if (args.commit) {
    cmdArgs.push("--commit", String(args.commit));
    hasScope = true;
  }
  if (args.title) {
    cmdArgs.push("--title", String(args.title));
  }

  const prompt = args.prompt;
  if (!hasScope && !prompt) {
    cmdArgs.push("--uncommitted");
  }

  if (prompt) cmdArgs.push("-");
  return runCodexSubprocess(codexBin, cmdArgs, prompt || null, cwd);
}

async function dispatchRequest(msg) {
  const reqId = msg.id;
  const method = msg.method || "";
  const params = msg.params && typeof msg.params === "object" ? msg.params : {};

  // Notifications have no id.
  if (reqId === undefined || reqId === null) {
    return;
  }

  if (method === "initialize") {
    const clientVer = params.protocolVersion || PROTOCOL_VERSION;
    sendResult(reqId, {
      protocolVersion: clientVer,
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
    });
    return;
  }

  if (method === "ping") {
    sendResult(reqId, {});
    return;
  }

  if (method === "tools/list") {
    sendResult(reqId, { tools: TOOLS });
    return;
  }

  if (method === "tools/call") {
    const toolName = params.name || "";
    const toolArgs = params.arguments || {};
    const result = await handleToolCall(toolName, toolArgs);
    sendResult(reqId, result);
    return;
  }

  sendError(reqId, -32601, `Method not found: ${method}`);
}

function main() {
  const pending = new Set();
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  rl.on("line", (rawLine) => {
    const line = rawLine.trim();
    if (!line) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch (exc) {
      process.stderr.write(`Invalid JSON input: ${exc.message || exc}\n`);
      return;
    }
    if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
      return;
    }
    const task = dispatchRequest(msg).catch((exc) => {
      if (msg.id !== undefined && msg.id !== null) {
        sendError(msg.id, -32603, `Internal error: ${exc.message || exc}`);
      }
    });
    pending.add(task);
    task.finally(() => pending.delete(task));
  });

  rl.on("close", () => {
    Promise.allSettled([...pending]).then(() => {
      process.exit(0);
    });
  });
}

function isEntrypoint() {
  if (!process.argv[1]) return false;
  try {
    const entry = fs.realpathSync(process.argv[1]);
    const self = fs.realpathSync(fileURLToPath(import.meta.url));
    return IS_WINDOWS ? entry.toLowerCase() === self.toLowerCase() : entry === self;
  } catch {
    return import.meta.url === pathToFileURL(process.argv[1]).href;
  }
}

if (isEntrypoint()) {
  main();
}
