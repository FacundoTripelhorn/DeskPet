// @ts-nocheck -- not type-clean yet; remove this line once `npm run typecheck` passes without it (see tsconfig.core.json).
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

/** Test fixture: an in-process stand-in for `agent acp` that records every JSON-RPC message. */

export const INIT_RESULT = {
  protocolVersion: 1,
  agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
  authMethods: [{ id: "cursor_login", name: "Cursor Login" }],
};

export function createFakeAgent() {
  const messages = [];
  const children = [];
  let active = null;

  function finishChild(child, code, signal) {
    if (child.exited) return;
    child.exited = true;
    child.emit("exit", code, signal);
  }

  function createChild(cwd) {
    const child = new EventEmitter();
    child.cwd = cwd ?? null;
    child.index = children.length;
    /** A spawned OS process has a pid; DeskPet only counts it gone once its exit is seen. */
    child.pid = 40_000 + children.length;
    /** This child's own JSON-RPC log; `messages` above keeps every child's, in order. */
    child.messages = [];
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.killed = false;
    child.exited = false;
    child.kill = (signal = "SIGTERM") => {
      child.killed = true;
      finishChild(child, null, signal);
    };
    child.stdin.on("finish", () => finishChild(child, 0, null));
    const write = (payload) => child.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...payload })}\n`);
    child.reply = (id, result) => write({ id, result });
    child.fail = (id, error) => write({ id, error });
    child.notify = (method, params) => write({ method, params });
    child.request = (id, method, params) => write({ id, method, params });
    child.exit = (code = 1, signal = null) => finishChild(child, code, signal);
    child.last = (method) => child.messages.filter((message) => message.method === method).at(-1);
    child.count = (method) => child.messages.filter((message) => message.method === method).length;
    let buffer = "";
    child.stdin.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line.trim()) {
          const message = JSON.parse(line);
          messages.push(message);
          child.messages.push(message);
        }
        newline = buffer.indexOf("\n");
      }
    });
    return child;
  }

  return {
    messages,
    /** One record per spawned process (Issue #30): its cwd, its own log and its own helpers. */
    children,
    get spawnCount() {
      return children.length;
    },
    get child() {
      return active;
    },
    spawn(cwd) {
      active = createChild(cwd);
      children.push(active);
      return active;
    },
    reply(id, result) {
      active.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
    },
    notify(method, params) {
      active.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
    },
    /** A request from the agent to DeskPet, such as `session/request_permission`. */
    request(id, method, params) {
      active.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    },
    exit(code = 1, signal = null) {
      finishChild(active, code, signal);
    },
  };
}

export function lastMessage(agent, method) {
  return agent.messages.filter((message) => message.method === method).at(-1);
}

export function countMethod(agent, method) {
  return agent.messages.filter((message) => message.method === method).length;
}

export function prompts(agent) {
  return agent.messages.filter((message) => message.method === "session/prompt").map((message) => message.params.prompt[0].text);
}

export function waitFor(predicate, label = "controller fixture") {
  if (predicate()) return Promise.resolve();
  return new Promise((resolveWait, rejectWait) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer);
        resolveWait();
      } else if (Date.now() - started > 2000) {
        clearInterval(timer);
        rejectWait(new Error(`timed out waiting for ${label}`));
      }
    }, 5);
  });
}

/** Answer initialize + authenticate. Optional `initResult` overrides advertised capabilities. */
export async function handshakeNumber(agent, count, initResult = INIT_RESULT) {
  await waitFor(() => countMethod(agent, "initialize") >= count, "initialize");
  agent.reply(lastMessage(agent, "initialize").id, initResult);
  await waitFor(() => countMethod(agent, "authenticate") >= count, "authenticate");
  agent.reply(lastMessage(agent, "authenticate").id, {});
}

export function chunk(agent, sessionId, text) {
  agent.notify("session/update", {
    sessionId,
    update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
  });
}

/** Replay a user message chunk during `session/load` (Issue #7 phase 3). */
export function userChunk(agent, sessionId, text) {
  agent.notify("session/update", {
    sessionId,
    update: { sessionUpdate: "user_message_chunk", content: { type: "text", text } },
  });
}

/**
 * Answer initialize + authenticate, then accept `session/load` for the given id.
 * Optionally emit history replay chunks before the load result.
 */
export async function acceptLoad(agent, {
  sessionId,
  handshakes = 1,
  initResult = INIT_RESULT,
  replay = [],
  beforeLoad = 0,
} = {}) {
  await handshakeNumber(agent, handshakes, initResult);
  await waitFor(() => countMethod(agent, "session/load") > beforeLoad, "session/load");
  const load = lastMessage(agent, "session/load");
  for (const entry of replay) {
    if (entry.role === "user") userChunk(agent, sessionId, entry.text);
    else chunk(agent, sessionId, entry.text);
  }
  agent.reply(load.id, {});
}
