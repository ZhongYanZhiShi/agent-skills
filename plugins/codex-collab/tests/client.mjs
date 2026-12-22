import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export const bridge = fileURLToPath(new URL("../scripts/codex_mcp_bridge.mjs", import.meta.url));

export function connect(cwd, env = {}, script = bridge) {
  const child = spawn(process.execPath, [script], {
    cwd, env: { ...process.env, CODEX_COLLAB_WORKER: "", ...env },
  });
  const closed = once(child, "close");
  const pending = new Map();
  let sequence = 0;
  let diagnostics = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    diagnostics += chunk;
  });
  createInterface({ input: child.stdout }).on("line", (line) => {
    const msg = JSON.parse(line);
    const handler = pending.get(msg.id);
    if (!handler) throw new Error("Unexpected response " + line);
    pending.delete(msg.id);
    if (msg.error) handler.reject(new Error(msg.error.message));
    else handler.resolve(msg.result);
  });
  const send = (msg) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
  function request(method, params, id = ++sequence) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error("No response for " + method + " " + diagnostics));
      }, 10000);
      pending.set(id, {
        resolve(value) {
          clearTimeout(timer);
          resolve(value);
        },
        reject(err) {
          clearTimeout(timer);
          reject(err);
        },
      });
      send({ id, method, params });
    });
  }
  return {
    request,
    send,
    call: (name, args, id) => request("tools/call", { name, arguments: args }, id),
    async close() {
      child.stdin.end();
      const timer = setTimeout(() => child.kill(), 6000);
      const [code] = await closed;
      clearTimeout(timer);
      if (code !== 0) throw new Error("Bridge closed abnormally " + diagnostics);
    },
  };
}
