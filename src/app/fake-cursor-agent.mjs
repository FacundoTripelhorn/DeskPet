import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

/** Test fixture: an in-process stand-in for `agent acp` that records every JSON-RPC message. */

/**
 * One JSON-RPC message, as DeskPet wrote it to the stand-in's stdin.
 * @typedef {{ jsonrpc?: string, id?: number | string, method?: string, params?: RpcParams, result?: unknown, error?: unknown }} RpcMessage
 */

/** @typedef {{ prompt?: Array<{ type?: string, text?: string }> } & Record<string, unknown>} RpcParams */

/** @typedef {number | string | undefined} RpcId */

const JSONRPC_VERSION = "2.0";
const PROMPT_METHOD = "session/prompt";
const UPDATE_METHOD = "session/update";
const DEFAULT_KILL_SIGNAL = "SIGTERM";
const DEFAULT_EXIT_CODE = 1;
const FIRST_PID = 40_000;
const WAIT_TIMEOUT_MS = 2000;
const WAIT_POLL_MS = 5;
const Role = Object.freeze({ USER: "user" });
const UpdateKind = Object.freeze({ AGENT: "agent_message_chunk", USER: "user_message_chunk" });

export const INIT_RESULT = {
  protocolVersion: 1,
  agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
  authMethods: [{ id: "cursor_login", name: "Cursor Login" }],
};

/** @param {RpcMessage[]} messages @param {string} method */
function withMethod(messages, method) {
  return messages.filter((message) => message.method === method);
}

/** One spawned stand-in process: its cwd, its own log and its own helpers. */
export class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  stdin = new PassThrough();
  killed = false;
  exited = false;
  /**
   * This child's own JSON-RPC log; the agent's `messages` keeps every child's, in order.
   * @type {RpcMessage[]}
   */
  messages = [];
  #buffer = "";
  #shared;

  /**
   * @param {string | null | undefined} cwd
   * @param {number} index
   * @param {RpcMessage[]} shared every child's log, in order
   */
  constructor(cwd, index, shared) {
    super();
    this.cwd = cwd ?? null;
    this.index = index;
    /** A spawned OS process has a pid; DeskPet only counts it gone once its exit is seen. */
    this.pid = FIRST_PID + index;
    this.#shared = shared;
    this.stdin.on("finish", () => this.exit(0, null));
    this.stdin.on("data", (/** @type {Buffer} */ data) => this.#read(data));
  }

  /** @param {Buffer} data */
  #read(data) {
    this.#buffer += data.toString("utf8");
    let newline = this.#buffer.indexOf("\n");
    while (newline !== -1) {
      const line = this.#buffer.slice(0, newline);
      this.#buffer = this.#buffer.slice(newline + 1);
      if (line.trim()) {
        const message = /** @type {RpcMessage} */ (JSON.parse(line));
        this.#shared.push(message);
        this.messages.push(message);
      }
      newline = this.#buffer.indexOf("\n");
    }
  }

  /** @param {Record<string, unknown>} payload */
  #write(payload) {
    this.stdout.write(`${JSON.stringify({ jsonrpc: JSONRPC_VERSION, ...payload })}\n`);
  }

  /** @param {NodeJS.Signals | string} [signal] */
  kill(signal = DEFAULT_KILL_SIGNAL) {
    this.killed = true;
    this.exit(null, signal);
    return true;
  }

  /** @param {RpcId} id @param {unknown} result */
  reply(id, result) {
    this.#write({ id, result });
  }

  /** @param {RpcId} id @param {unknown} error */
  fail(id, error) {
    this.#write({ id, error });
  }

  /** @param {string} method @param {unknown} params */
  notify(method, params) {
    this.#write({ method, params });
  }

  /**
   * A request from the agent to DeskPet, such as `session/request_permission`.
   * @param {RpcId} id
   * @param {string} method
   * @param {unknown} params
   */
  request(id, method, params) {
    this.#write({ id, method, params });
  }

  /** @param {number | null} [code] @param {string | null} [signal] */
  exit(code = DEFAULT_EXIT_CODE, signal = null) {
    if (this.exited) return;
    this.exited = true;
    this.emit("exit", code, signal);
  }

  /** @param {string} method */
  last(method) {
    return withMethod(this.messages, method).at(-1);
  }

  /** @param {string} method */
  count(method) {
    return withMethod(this.messages, method).length;
  }
}

/** The stand-in agent: spawns children and speaks for the latest one. */
export class FakeAgent {
  /** @type {RpcMessage[]} */
  messages = [];
  /** @type {FakeChild[]} one record per spawned process */
  children = [];
  /** @type {FakeChild | null} */
  #active = null;

  get spawnCount() {
    return this.children.length;
  }

  get child() {
    return this.#active;
  }

  /** @param {string | null} [cwd] */
  spawn(cwd) {
    const child = new FakeChild(cwd, this.children.length, this.messages);
    this.#active = child;
    this.children.push(child);
    return child;
  }

  #current() {
    if (!this.#active) throw new Error("the fake agent has not spawned a process yet");
    return this.#active;
  }

  /** @param {RpcId} id @param {unknown} result */
  reply(id, result) {
    this.#current().reply(id, result);
  }

  /** @param {string} method @param {unknown} params */
  notify(method, params) {
    this.#current().notify(method, params);
  }

  /** A request from the agent to DeskPet. @param {RpcId} id @param {string} method @param {unknown} params */
  request(id, method, params) {
    this.#current().request(id, method, params);
  }

  /** @param {number | null} [code] @param {string | null} [signal] */
  exit(code = DEFAULT_EXIT_CODE, signal = null) {
    this.#current().exit(code, signal);
  }
}

export function createFakeAgent() {
  return new FakeAgent();
}

/** @param {FakeAgent} agent @param {string} method */
export function lastMessage(agent, method) {
  return withMethod(agent.messages, method).at(-1);
}

/** @param {FakeAgent} agent @param {string} method */
export function countMethod(agent, method) {
  return withMethod(agent.messages, method).length;
}

/** @param {FakeAgent} agent */
export function prompts(agent) {
  return withMethod(agent.messages, PROMPT_METHOD).map((message) => message.params?.prompt?.[0]?.text);
}

/** @param {() => boolean} predicate @param {string} [label] @returns {Promise<void>} */
export function waitFor(predicate, label = "controller fixture") {
  if (predicate()) return Promise.resolve();
  return new Promise((resolveWait, rejectWait) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer);
        resolveWait();
      } else if (Date.now() - started > WAIT_TIMEOUT_MS) {
        clearInterval(timer);
        rejectWait(new Error(`timed out waiting for ${label}`));
      }
    }, WAIT_POLL_MS);
  });
}

/**
 * Answer initialize + authenticate. Optional `initResult` overrides advertised capabilities.
 * @param {FakeAgent} agent
 * @param {number} count
 * @param {unknown} [initResult]
 */
export async function handshakeNumber(agent, count, initResult = INIT_RESULT) {
  await waitFor(() => countMethod(agent, "initialize") >= count, "initialize");
  agent.reply(lastMessage(agent, "initialize")?.id, initResult);
  await waitFor(() => countMethod(agent, "authenticate") >= count, "authenticate");
  agent.reply(lastMessage(agent, "authenticate")?.id, {});
}

/**
 * @param {string} kind
 * @returns {(agent: FakeAgent, sessionId: string, text: string) => void} sends one text chunk of that kind
 */
function textUpdate(kind) {
  return (agent, sessionId, text) => agent.notify(UPDATE_METHOD, {
    sessionId,
    update: { sessionUpdate: kind, content: { type: "text", text } },
  });
}

/** An agent message chunk. */
export const chunk = textUpdate(UpdateKind.AGENT);

/** Replay a user message chunk during `session/load`. */
export const userChunk = textUpdate(UpdateKind.USER);

/**
 * @typedef {object} LoadOptions
 * @property {string} sessionId
 * @property {number} [handshakes]
 * @property {unknown} [initResult]
 * @property {Array<{ role: string, text: string }>} [replay]
 * @property {number} [beforeLoad]
 */

/**
 * Answer initialize + authenticate, then accept `session/load` for the given id.
 * Optionally emit history replay chunks before the load result.
 * @param {FakeAgent} agent
 * @param {LoadOptions} options
 */
export async function acceptLoad(agent, {
  sessionId,
  handshakes = 1,
  initResult = INIT_RESULT,
  replay = [],
  beforeLoad = 0,
}) {
  await handshakeNumber(agent, handshakes, initResult);
  await waitFor(() => countMethod(agent, "session/load") > beforeLoad, "session/load");
  const load = lastMessage(agent, "session/load");
  for (const entry of replay) {
    if (entry.role === Role.USER) userChunk(agent, sessionId, entry.text);
    else chunk(agent, sessionId, entry.text);
  }
  agent.reply(load?.id, {});
}
