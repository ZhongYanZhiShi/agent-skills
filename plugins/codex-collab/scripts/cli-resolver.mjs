import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expandHome } from "./command-builder.mjs";
import { execute } from "./process-runner.mjs";

const IS_WINDOWS = process.platform === "win32";
const CODEX_DESKTOP_BIN =
  "/Applications/Codex.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";

let cachedResolution = null;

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

export async function resolveCodexBin(
  env = process.env,
  platform = process.platform,
  { verify = true, signal } = {},
) {
  const isWin = platform === "win32";
  const cacheKey = verify ? `${platform}\0${env.CODEX_BIN || ""}\0${env.PATH || env.Path || ""}` : null;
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
      rawCandidates.push(path.join(env.LOCALAPPDATA, "Programs", "OpenAI", "Codex", "bin", "codex.exe"));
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
      usable.push(path.resolve(candidate));
    }
  }

  if (!usable.length && !verify) return isWin ? "codex.exe" : "codex";

  if (!verify) return usable[0];
  for (const candidate of usable) {
    signal?.throwIfAborted();
    const code = await execute(candidate, ["--version"], { timeout: 5000, signal }).catch(() => -1);
    signal?.throwIfAborted();
    if (code === 0) {
      cachedResolution = { key: cacheKey, bin: candidate };
      return candidate;
    }
  }
  throw new Error("No working Codex CLI found. Check CODEX_BIN and PATH.");
}
