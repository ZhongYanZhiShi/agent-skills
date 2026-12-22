import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { connect } from "./client.mjs";

export function fixture(t, env = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "collab-")));
  const file = path.join(root, "cli.cjs");
  fs.writeFileSync(
    file,
    `#!/usr/bin/env node
const fs = require("node:fs");
const argv = process.argv.slice(2);
const log = data => fs.appendFileSync(process.env.LOG, JSON.stringify(data) + "\\n");
const emit = data => console.log(JSON.stringify(data));
if (argv[0] === "--version") {
  log({probe:true});
  setTimeout(() => process.exit(0), Number(process.env.PROBE_DELAY || 0));
} else {
  let input = "";
  process.stdin.setEncoding("utf8").on("data", s => input += s).on("end", () => {
    log({argv, cwd:process.cwd(), input, pid:process.pid, worker:process.env.CODEX_COLLAB_WORKER});
    // Fixture commands occupy the last line. Keep the complete CLI input in the log.
    const command = input.split("\\n").at(-1);
    if (command === "tree") {
      const child = require("node:child_process").spawn(process.execPath, ["-e",
        "process.on('SIGTERM', () => {});process.stdout.write('ready');setInterval(()=>{},1000)"]);
      child.stdout.once("data", () => log({descendant:child.pid}));
      return;
    }
    if (command === "wait") return setInterval(() => {}, 1000);
    if (command === "empty") return;
    if (command === "crash") process.exitCode = 1;
    emit({type:"thread.started",thread_id:"fixture"});
    if (command === "retry") emit({type:"error",message:"transient"});
    emit({type:"item.completed",item:{type:"agent_message",text:"message"}});
    if (command === "fail") emit({type:"turn.failed",error:{message:"failure detail"}});
    else emit({type:"turn.completed"});
  });
}`,
    { mode: 0o755 },
  );
  let bin = file;
  if (process.platform === "win32") {
    bin = path.join(root, "codex.cmd");
    fs.writeFileSync(bin, '@echo off\r\n"' + process.execPath + '" "%~dp0cli.cjs" %*\r\n');
  }
  const log = path.join(root, "log");
  fs.writeFileSync(log, "");
  const client = connect(root, { CODEX_BIN: bin, LOG: log, SSH_CONNECTION: "", ...env });
  t.after(async () => {
    await client.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const calls = () =>
    fs
      .readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  return { ...client, root, calls };
}
