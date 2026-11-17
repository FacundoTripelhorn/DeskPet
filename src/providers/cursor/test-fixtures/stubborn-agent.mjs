/**
 * Test fixture (Issue #52): a real OS process that speaks just enough line-delimited JSON-RPC to
 * stand in for `agent acp`, and, like the real Cursor CLI on Windows (docs/design.md, "What Cursor's ACP does"),
 * does NOT exit when stdin reaches EOF. With STUBBORN_IGNORE_TERM=1 it also ignores SIGTERM
 * (POSIX only; nothing can ignore TerminateProcess or SIGKILL). Its last argv entry is "acp" so
 * its command line matches the agent pattern. It never starts another process.
 */
/** @param {Record<string, unknown>} message */
const write = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

if (process.env.STUBBORN_IGNORE_TERM === "1") process.on("SIGTERM", () => {});
// Ignore EOF on purpose: keep the event loop alive regardless of stdin.
setInterval(() => {}, 60_000);

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (text) => {
  buffer += text;
  let newline = buffer.indexOf("\n");
  while (newline !== -1) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    newline = buffer.indexOf("\n");
    if (!line.trim()) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }
    handle(message);
  }
});
process.stdin.on("end", () => {
  process.stderr.write("stubborn-agent: stdin closed, staying alive\n");
});

/** @param {any} message */
function handle(message) {
  if (message.id == null || !message.method) return;
  const { id, method, params } = message;
  if (method === "initialize") {
    write({
      id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        authMethods: [{ id: "cursor_login", name: "Cursor Login" }],
      },
    });
  } else if (method === "authenticate") {
    write({ id, result: {} });
  } else if (method === "session/new") {
    write({ id, result: { sessionId: "stubborn-session" } });
  } else if (method === "session/load") {
    write({ id, result: {} });
  } else if (method === "session/prompt") {
    write({
      method: "session/update",
      params: { sessionId: params?.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi" } } },
    });
    // A "hang" prompt never answers, so a test can interrupt a working turn.
    if (params?.prompt?.[0]?.text !== "hang") write({ id, result: { stopReason: "end_turn" } });
  } else if (method === "test/echo") {
    write({ id, result: params });
  } else if (method === "test/split") {
    // One response written in several small chunks, with pauses.
    const text = `${JSON.stringify({ jsonrpc: "2.0", id, result: params })}\n`;
    const parts = [text.slice(0, 3), text.slice(3, 11), text.slice(11)];
    parts.forEach((part, index) => setTimeout(() => process.stdout.write(part), index * 15));
  } else if (method === "test/stderr") {
    process.stderr.write(`${params?.text ?? ""}\n`);
    write({ id, result: { written: true } });
  } else if (method === "test/pid") {
    write({ id, result: { pid: process.pid } });
  } else {
    write({ id, error: { code: -32601, message: `unknown ${method}` } });
  }
}
