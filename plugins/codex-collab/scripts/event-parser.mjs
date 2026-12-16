// Retain only the current JSONL record and the fields needed for the final response.
// Large tool output events can be skipped. The CLI also writes the final answer via -o.
const MAX_LINE = 4 * 1024 * 1024;
const MAX_DIAGNOSTICS = 16 * 1024;

export function createEventParser() {
  let partial = "";
  let skipping = false;
  let threadId = null;
  let terminal;
  let message = "";
  let errors = "";
  let stderr = "";

  function consume(line) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      return;
    }
    switch (event?.type) {
      case "thread.started":
        threadId = event.thread_id || event.threadId || threadId;
        break;
      case "item.completed":
        if (event.item?.type === "agent_message" && typeof event.item.text === "string") {
          message = event.item.text.trim();
        }
        break;
      case "turn.completed":
        terminal = event.type;
        break;
      case "turn.failed":
      case "error": {
        if (event.type === "turn.failed") terminal = event.type;
        const detail = event.error?.message ?? event.error ?? event.message ?? JSON.stringify(event);
        errors = (errors + "\n" + detail).slice(-MAX_DIAGNOSTICS);
        break;
      }
    }
  }

  return {
    stdout(chunk) {
      let start = 0;
      while (start < chunk.length) {
        const end = chunk.indexOf("\n", start);
        const fragment = chunk.slice(start, end < 0 ? undefined : end);
        if (partial.length + fragment.length > MAX_LINE) skipping = true;
        if (!skipping) partial += fragment;
        if (end < 0) break;
        if (!skipping) consume(partial);
        partial = "";
        skipping = false;
        start = end + 1;
      }
    },
    stderr(chunk) {
      stderr = (stderr + chunk).slice(-MAX_DIAGNOSTICS);
    },
    result(code, fileText) {
      if (partial && !skipping) consume(partial);
      // A progress message by itself never establishes that the task finished.
      if (code !== 0 || terminal === "turn.failed" || (!terminal && (!fileText || errors))) {
        const reason =
          code !== 0
            ? "Codex exited with code " + code
            : terminal === "turn.failed"
              ? "Codex turn failed."
              : "Incomplete Codex response.";
        const error = [reason, errors.trim(), stderr.trim(), fileText].filter(Boolean).join("\n");
        return {
          isError: true,
          content: [{ type: "text", text: error }],
          structuredContent: { threadId, error },
        };
      }
      const content = fileText || message || "(Codex returned no text output.)";
      const text = threadId ? content + "\n\n[codex threadId: " + threadId + "]" : content;
      return { content: [{ type: "text", text }], structuredContent: { threadId, content } };
    },
  };
}
