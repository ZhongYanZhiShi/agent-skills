import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createEventParser } from "./event-parser.mjs";

const IS_WINDOWS = process.platform === "win32";
const timeoutSec = Number(process.env.CODEX_MCP_TIMEOUT_SEC);
const TIMEOUT_MS =
  Number.isInteger(timeoutSec) && timeoutSec > 0 && timeoutSec <= 2147483 ? timeoutSec * 1000 : 1200000;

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
    env: { ...process.env, CODEX_COLLAB_WORKER: "1" },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    detached: !IS_WINDOWS,
  };

  if (IS_WINDOWS && /\.(cmd|bat)$/i.test(codexBin)) {
    // Batch files expand percent variables and reparse embedded quotes. Keep
    // free-form prompts on stdin, and reject ambiguous argv on this path.
    if ([codexBin, ...cmdArgs].some((arg) => /[\r\n%]|"[^"]*[&|<>^]/.test(arg))) {
      throw new Error(
        "Cannot safely pass this argument to a Windows batch shim. Use a native Codex executable.",
      );
    }
    const comspec = process.env.ComSpec || "cmd.exe";
    const commandLine = [quoteWinCmdArg(codexBin), ...cmdArgs.map(quoteWinCmdArg)].join(" ");
    return spawn(comspec, ["/d", "/v:off", "/s", "/c", `"${commandLine}"`], {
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
    content: [
      {
        type: "text",
        text: `Codex could not start the Windows sandbox runner: ${detail}. Repository review did not complete. Retry the review from your signed-in Windows desktop session.`,
      },
    ],
  };
}

// Each POSIX command leads its own process group. Windows shims need tree termination.
function stopTree(child) {
  if (!child.pid) return;
  if (IS_WINDOWS) {
    const killer = spawn("taskkill.exe", ["/pid", String(child.pid), "/t", "/f"], {
      windowsHide: true,
      stdio: "ignore",
    });
    killer.on("error", () => child.kill());
    killer.on("exit", (code) => {
      if (code) child.kill();
    });
    return;
  }
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill();
    return;
  }
  // A descendant may close its stdio and ignore TERM even after the leader exits.
  setTimeout(() => {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      /* group already exited */
    }
  }, 1000);
}

export async function execute(bin, argv, { cwd, signal, timeout, input, stdout, stderr }) {
  signal?.throwIfAborted();
  const child = spawnCodexProcess(bin, argv, cwd);
  return new Promise((resolve, reject) => {
    let failure;
    function stop(reason) {
      if (failure) return;
      failure = reason;
      stopTree(child);
    }
    const cancel = () => stop(signal.reason);
    const timer = setTimeout(
      () => stop(new Error("Codex command timed out after " + timeout / 1000 + "s.")),
      timeout,
    );
    signal?.addEventListener("abort", cancel, { once: true });
    child.once("error", (err) => {
      failure ??= err;
    });
    child.once("close", (code, exitSignal) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      if (failure) reject(failure);
      else resolve(code ?? exitSignal);
    });
    child.stdout.setEncoding("utf8").on("data", stdout ?? (() => {}));
    child.stderr.setEncoding("utf8").on("data", stderr ?? (() => {}));
    child.stdin.on("error", () => {}); // The CLI may exit before reading the prompt.
    child.stdin.end(input);
  });
}

export async function checkWindowsSshReviewRunner(bin, cwd, signal) {
  if (!IS_WINDOWS || !process.env.SSH_CONNECTION) return;
  const argv = [
    "sandbox",
    "--include-managed-config",
    "--permission-profile",
    ":read-only",
    "--",
    "cmd.exe",
    "/d",
    "/c",
    "exit 0",
  ];
  let diagnostics = "";
  const collect = (chunk) => {
    diagnostics = (diagnostics + chunk).slice(-8192);
  };
  try {
    const code = await execute(bin, argv, {
      cwd,
      signal,
      timeout: 30000,
      stdout: collect,
      stderr: collect,
    });
    const timeout = diagnostics.match(WINDOWS_RUNNER_PIPE_TIMEOUT);
    if (code && timeout) return windowsReviewRunnerError(timeout[0]);
    if (code >>> 0 === 0xc0000142)
      return windowsReviewRunnerError("Windows initialization failed (0xC0000142)");
    // Older CLIs may not support this probe. Let the real review handle those versions.
  } catch (err) {
    signal.throwIfAborted();
    return windowsReviewRunnerError(err.message);
  }
}

export async function runCodexSubprocess(bin, { argv, prompt, cwd }, signal) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "codex-mcp-"));
  const output = path.join(dir, "answer.txt");
  const parser = createEventParser();
  try {
    const command = [...argv];
    command.splice(command.indexOf("--json") + 1, 0, "-o", output);
    const code = await execute(bin, command, {
      cwd,
      signal,
      input: prompt,
      timeout: TIMEOUT_MS,
      stdout: parser.stdout,
      stderr: parser.stderr,
    });
    const text = await fs.readFile(output, "utf8").catch((err) => {
      if (err.code !== "ENOENT") throw err;
      return "";
    });
    return parser.result(code, text.trim());
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
