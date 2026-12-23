export const denied = "Codex Collab blocked this host tool. For inspection, use a read tool or ask the " +
  "plugin's codex tool a scoped read-only question with the project cwd. For authorized edits only, " +
  "delegate your chosen steps and tests. If unavailable, report the blocker. Do not bypass the guard.";

export const directNotice = "The user explicitly requested direct host edits for this turn. " +
  "Work directly within the requested scope and normal permissions.";

// Accept a leading user directive only. Quoted examples and mentions inside a task do not opt out.
export function requestsDirectEdits(text) {
  if (typeof text !== "string") return false;
  const start = text.trimStart();
  if (/^\[(?:宿主直改|host-edit)\](?=\s|$)/i.test(start)) return true;
  const first = start.split(/[。！!\n]/, 1)[0];
  if (/[?？]/.test(first)) return false;
  const directive = first.replace(/^(?:这次|本轮|本次)?不用插件[，,]\s*/, "").split(/[，,：:]/, 1)[0].trim();
  return /^(?:本轮|这次|本次)?(?:请)?(?:由|让)?(?:你|(?:当前)?宿主(?:智能体)?|当前智能体)(?:自己|亲自|直接)(?:改|修改|改代码|修改代码|修复|编码|实现)$/.test(directive);
}

// Match literal inspection commands. Unknown programs, shell expansion and script runners go to the worker.
function inspection(words) {
  const [program, ...args] = words;
  if (["pwd", "ls", "cat", "head", "tail", "wc", "nl", "stat", "grep", "which"].includes(program)) return true;
  if (program === "rg") return !args.some((arg) => /^--(?:pre|hostname-bin)(?:=|$)/.test(arg));
  if (program === "sed") return args[0] === "-n" && /^\d+(?:,\d+)?p$/.test(args[1]) &&
    args.slice(2).every((arg) => !arg.startsWith("-"));
  if (program !== "git") return false;
  if (args[0] === "-C") args.splice(0, 2);
  if (args[0] === "--no-pager") args.shift();
  if (args[0] === "--literal-pathspecs" && args[1] === "diff") args.shift();
  const subcommand = args.shift();
  if (subcommand === "branch") return args.length === 1 && args[0] === "--show-current";
  if (subcommand === "rev-list") {
    return args.length === 2 && args[0] === "--count" && (args[1] === "--all" || /^[\w][\w./~-]*$/.test(args[1]));
  }
  if (subcommand === "ls-files" && args.length === 2 &&
      args[0] === "--others" && args[1] === "--exclude-standard") return true;
  if (!["status", "diff", "log", "show", "ls-files", "rev-parse", "grep", "merge-base"].includes(subcommand)) {
    return false;
  }
  return args.every((arg) => !arg.startsWith("-") ||
    (subcommand === "log" && arg === "--no-merges") ||
    (subcommand === "diff" && arg === "--quiet") ||
    (subcommand === "rev-parse" && ["--is-inside-work-tree", "--is-shallow-repository"].includes(arg)) ||
    /^(?:--|-[0-9]+|-[npU]\d*|-[bsu]+|--(?:cached|staged|stat|shortstat|check|name-only|name-status|oneline|short|branch|porcelain|show-toplevel|abbrev-ref|no-color|no-ext-diff|no-textconv|no-renames))$/.test(arg));
}

export function readOnlyCommand(command) {
  if (typeof command !== "string" || /[\r\n\0\\$\x60<>(){}!]/.test(command)) return false;
  const words = [];
  const tokens = /[ \t]*(?:'([^']*)'|"([^"]*)"|([^\s'";&|]+)|(&&|\||;))(?=[ \t;&|]|$)/y;
  const line = command.trim();
  while (tokens.lastIndex < line.length) {
    const token = tokens.exec(line);
    if (!token) return false;
    if (token[4]) {
      if (!inspection(words)) return false;
      words.length = 0;
    } else {
      if (token[3] && /[*?\[]/.test(token[3])) return false;
      words.push(token[1] ?? token[2] ?? token[3]);
    }
  }
  return inspection(words);
}

const writes = new Set([
  "edit", "write", "multiedit", "notebookedit", "applypatch", "patch", "writefile", "editfile",
  "replacefilecontent", "multireplacefilecontent", "writetofile", "createfile", "deletefile",
  "renamefile", "movefile", "copyfile", "appendfile", "inserttext", "replacestringinfile",
  "patchfile", "savefile", "strreplaceeditor", "multireplacestringinfile", "createorupdatefile",
  "agent", "task", "subagent", "spawnagent", "invokesubagent", "definesubagent", "writestdin", "sendinput",
  "execute", "codemode", "exec", "runterminalcmd", "executecommand", "executecode", "noderepl", "runscript",
]);

export function blocksHostTool(name, input = {}) {
  if (name === "call_mcp_tool") {
    name = input?.ToolName;
    input = input?.Arguments;
  }
  if (typeof name !== "string" || !name) return true;
  if (/(?:^|_)node_repl__js$/i.test(name)) return true;
  // Some hosts prefix MCP methods with a server name and a single underscore.
  const method = name.split("__").at(-1);
  const parts = method.toLowerCase().split(/[-_]/);
  for (let i = 0; i < parts.length; i++) {
    const key = parts.slice(i).join("");
    if (writes.has(key) && (i === 0 || !["agent", "task"].includes(key))) return true;
    if (["bash", "powershell", "shell", "shellcommand", "execcommand", "runcommand"].includes(key)) {
      const commands = [input?.command, input?.cmd, input?.CommandLine].filter((value) => value !== undefined);
      return !commands.length || !commands.every(readOnlyCommand);
    }
    if (key === "managetask") return input?.Action === "send_input";
  }
  return false;
}
