#!/usr/bin/env node
/**
 * Minimal zero-dependency stdio MCP server bridging to the local Codex CLI.
 * Works identically on macOS, Windows, and Linux using only Node.js built-ins.
 */

import fs from "node:fs";
import readline from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveCodexBin } from "./cli-resolver.mjs";
import { TOOLS, buildCommand, validate } from "./command-builder.mjs";
import { hostInstructions } from "./host-instructions.mjs";
import { runCodexSubprocess, checkWindowsSshReviewRunner } from "./process-runner.mjs";
export { TOOLS, resolveCodexBin };

const IS_WINDOWS = process.platform === "win32";
const PROTOCOL_VERSION = "2024-11-05";
const SERVER_INFO = { name: "codex-cli-bridge", version: "1.2.0" };

function sendJson(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function sendResult(reqId, result) {
  sendJson({ jsonrpc: "2.0", id: reqId, result });
}

function sendError(reqId, code, message) {
  sendJson({ jsonrpc: "2.0", id: reqId, error: { code, message } });
}

// Only retain routing context for this bridge lifetime. Permissions are per call.
const sessions = new Map();
const active = new Map();

async function handleToolCall(name, args, signal) {
  try {
    if (!hostInstructions) throw new Error("A Codex Collab worker cannot delegate again.");
    validate(name, args);
    const previousId = name === "codex-reply" ? (args.threadId ?? args.conversationId) : undefined;
    const options = { ...sessions.get(previousId), ...args };
    const command = buildCommand(name, options);
    const bin = await resolveCodexBin(process.env, process.platform, { signal });
    if (name === "codex-review") {
      const failure = await checkWindowsSshReviewRunner(bin, command.cwd, signal);
      if (failure) return failure;
    }
    const result = await runCodexSubprocess(bin, command, signal);
    signal.throwIfAborted();
    const id = result.structuredContent?.threadId || previousId;
    if (id && !result.isError) {
      sessions.delete(id);
      sessions.set(id, {
        // A read using the launch directory does not select a project for future edits.
        cwd: options.cwd ? command.cwd : undefined,
        model: options.model,
        reasoning_effort: options.reasoning_effort,
      });
      if (sessions.size > 256) sessions.delete(sessions.keys().next().value);
    }
    return result;
  } catch (err) {
    return { isError: true, content: [{ type: "text", text: err.message }] };
  }
}

async function dispatchRequest(msg) {
  const reqId = msg.id;
  const method = msg.method || "";
  const params = msg.params && typeof msg.params === "object" ? msg.params : {};

  // Notifications have no id.
  if (reqId === undefined || reqId === null) {
    if (method === "notifications/cancelled") active.get(params.requestId)?.abort();
    return;
  }

  if (method === "initialize") {
    const clientVer = params.protocolVersion || PROTOCOL_VERSION;
    sendResult(reqId, {
      protocolVersion: clientVer,
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
      instructions: hostInstructions,
    });
    return;
  }

  if (method === "ping") {
    sendResult(reqId, {});
    return;
  }

  if (method === "tools/list") {
    sendResult(reqId, { tools: hostInstructions ? TOOLS : [] });
    return;
  }

  if (method === "tools/call") {
    const toolName = params.name || "";
    const toolArgs = params.arguments ?? {};
    if (active.has(reqId)) return sendError(reqId, -32600, "Duplicate active request id");
    const controller = new AbortController();
    active.set(reqId, controller);
    try {
      const result = await handleToolCall(toolName, toolArgs, controller.signal);
      if (!controller.signal.aborted) sendResult(reqId, result);
    } finally {
      active.delete(reqId);
    }
    return;
  }

  sendError(reqId, -32601, `Method not found: ${method}`);
}

function main() {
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
    dispatchRequest(msg).catch((exc) => {
      if (msg.id !== undefined && msg.id !== null) {
        sendError(msg.id, -32603, `Internal error: ${exc.message || exc}`);
      }
    });
  });

  function shutdown() {
    for (const controller of active.values()) controller.abort();
    rl.close();
    process.stdin.destroy();
  }
  rl.once("close", shutdown);
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  process.stdout.on("error", shutdown);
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
