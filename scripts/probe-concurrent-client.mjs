/**
 * One ACP child for the concurrent-sessions probe.
 * Tracks JSON-RPC by request id; denies tool permissions; never echoes private data.
 *
 * Timing: every timestamp comes from the injected `now` clock (default `performance.now()`).
 * The orchestrator passes the SAME clock to every client and converts to one shared origin, so
 * timestamps from different processes are comparable regardless of when each process started.
 */

import { createInterface } from "node:readline";
import {
  categorizeProbeError,
  formatNotify,
  numericRpcCode,
  scrubText,
  transportFailure,
} from "./probe-concurrent-sanitize.mjs";

const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
const DEFAULT_PROMPT_TIMEOUT_MS = 120_000;

export const PROMPTS = Object.freeze({
  harmless: "Reply with exactly the single word READY. Do not use tools, do not read or write files, do not run shell commands.",
  slow: "Count from 1 to 30 in your reply, one number per line. Do not use tools, do not read or write files, do not run shell commands.",
  long: "Count from 1 to 300 in your reply, one number per line. Do not use tools, do not read or write files, do not run shell commands.",
});

/** Updates that show the provider working on the open prompt. Completion alone is not progress. */
const PROGRESS_UPDATES = new Set(["agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update", "plan"]);
/** History replayed by `session/load`. */
const REPLAY_UPDATES = new Set(["user_message_chunk", "agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update"]);

function emptyTurn() {
  return {
    submittedAt: null,
    firstProgressAt: null,
    lastProgressAt: null,
    completedAt: null,
    progressEvents: 0,
    stopReason: null,
    errorKind: null,
  };
}

/**
 * @param {object} options
 * @param {string} options.label - "A", "B", ...
 * @param {string} options.cwd - absolute temp working directory for this process
 * @param {(opts: { cwd: string }) => import("node:child_process").ChildProcess} options.spawnChild
 * @param {number} [options.requestTimeoutMs]
 * @param {(line: string) => void} [options.onLog]
 * @param {() => number} [options.now] - monotonic clock shared by every client of one probe run
 */
export function createAcpProbeClient(options) {
  const label = options.label;
  const cwd = options.cwd;
  const spawnChild = options.spawnChild;
  const requestTimeoutMs = Number.isFinite(options.requestTimeoutMs)
    ? options.requestTimeoutMs
    : DEFAULT_REQUEST_TIMEOUT_MS;
  const onLog = typeof options.onLog === "function" ? options.onLog : () => {};
  const now = typeof options.now === "function" ? options.now : () => performance.now();

  let child = null;
  let nextId = 1;
  const pending = new Map();
  let stopped = false;
  let exited = false;
  let transportBroken = false;
  let exitPromise = Promise.resolve();
  let stderrBytes = 0;
  let authenticated = false;
  let authKind = "none";
  let sessionId = null;
  let listCap = null;
  let loadCap = null;
  let lines = null;
  let promptOpen = false;
  let turn = emptyTurn();
  let loadingId = null;
  let replayEvents = 0;
  const counters = { permissionDenials: 0, malformedLines: 0, unknownResponses: 0, foreignUpdates: 0 };

  function rejectPending(error) {
    const failure = error?.transportError ? error : transportFailure(error);
    const waiters = [...pending.values()];
    pending.clear();
    for (const waiter of waiters) {
      try { waiter.reject(failure); } catch { /* ignore */ }
    }
  }

  function writeLine(message) {
    if (!child || exited || transportBroken || !child.stdin || child.stdin.destroyed || child.stdin.writable === false) {
      throw transportFailure(new Error("Cursor ACP process is not running"));
    }
    child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  function answer(id, payload) {
    try {
      writeLine({ jsonrpc: "2.0", id, ...payload });
    } catch {
      /* the process is gone; nothing to answer */
    }
  }

  function handleAgentRequest(message) {
    if (message.method === "session/request_permission") {
      // Deny by default: never select an allow option.
      counters.permissionDenials += 1;
      answer(message.id, { result: { outcome: { outcome: "cancelled" } } });
      onLog(`process.${label} permission=denied`);
      return;
    }
    if (message.method === "cursor/ask_question") {
      answer(message.id, { result: { outcome: { outcome: "skipped", reason: "probe skips interactive questions" } } });
      return;
    }
    if (message.method === "cursor/create_plan") {
      answer(message.id, { result: { outcome: { outcome: "rejected", reason: "probe rejects plans" } } });
      return;
    }
    // fs/* and terminal/* were not advertised; anything else is unknown.
    answer(message.id, { error: { code: -32601, message: "probe does not handle this method" } });
  }

  function handleUpdate(params) {
    const update = params?.update;
    const kind = typeof update?.sessionUpdate === "string" ? update.sessionUpdate : "";
    if (loadingId && params?.sessionId === loadingId) {
      if (REPLAY_UPDATES.has(kind)) replayEvents += 1;
      return;
    }
    if (!sessionId || params?.sessionId !== sessionId) {
      counters.foreignUpdates += 1;
      return;
    }
    if (!promptOpen || !PROGRESS_UPDATES.has(kind)) return;
    const at = now();
    if (turn.firstProgressAt == null) turn.firstProgressAt = at;
    turn.lastProgressAt = at;
    turn.progressEvents += 1;
  }

  function onLine(line) {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      counters.malformedLines += 1;
      return;
    }
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      counters.malformedLines += 1;
      return;
    }
    // Agent→client requests can reuse numeric ids that the client already has pending.
    // Route anything with a method first so a permission request never settles a prompt.
    if (typeof message.method === "string" && message.method) {
      if (message.method === "session/update" && message.id == null) {
        handleUpdate(message.params);
        return;
      }
      const note = formatNotify(message.method);
      if (note) onLog(`process.${label} ${note}`);
      if (message.id != null) handleAgentRequest(message);
      return;
    }
    if (message.id != null && ("result" in message || "error" in message)) {
      const waiter = pending.get(message.id);
      if (!waiter) {
        counters.unknownResponses += 1;
        return;
      }
      pending.delete(message.id);
      if (message.error) {
        // The provider message is scrubbed and only used for categorization, never printed.
        const raw = message.error && typeof message.error === "object" ? message.error : {};
        waiter.reject(Object.assign(new Error(scrubText(raw.message || "rpc error")), {
          rpc: { code: numericRpcCode(raw.code) },
        }));
      } else {
        waiter.resolve(message.result);
      }
      return;
    }
    counters.malformedLines += 1;
  }

  function send(method, params = {}, { timeoutMs } = {}) {
    if (!child || exited || transportBroken || stopped) {
      return Promise.reject(transportFailure(new Error("Cursor ACP process is not running")));
    }
    const id = nextId++;
    const limit = Number.isFinite(timeoutMs) ? timeoutMs : requestTimeoutMs;
    return new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        reject(new Error(`timeout waiting for ${method}`));
      }, limit);
      pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolvePromise(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      try {
        writeLine({ jsonrpc: "2.0", id, method, params });
      } catch (error) {
        pending.delete(id);
        clearTimeout(timer);
        reject(transportFailure(error));
      }
    });
  }

  function relative(value, origin) {
    return Number.isFinite(value) ? value - origin : null;
  }

  return {
    label,
    get cwd() { return cwd; },
    get pid() { return child?.pid ?? null; },
    get started() { return child != null; },
    get alive() { return Boolean(child) && !exited && !transportBroken && !stopped; },
    get exited() { return exited; },
    get authenticated() { return authenticated; },
    get hasSession() { return typeof sessionId === "string" && sessionId.length > 0; },
    /** For internal comparison only; never log it. */
    get sessionId() { return sessionId; },
    get listCap() { return listCap; },
    /** Advertised ACP `loadSession` capability. Distinct from loadSession(). */
    get supportsLoadSession() { return loadCap === true; },
    get authKind() { return authKind; },
    get stderrBytes() { return stderrBytes; },
    get permissionDenials() { return counters.permissionDenials; },
    get counters() { return { ...counters }; },
    get promptOpen() { return promptOpen; },
    get progressEvents() { return turn.progressEvents; },

    /** Timing of the latest prompt, relative to the caller's shared origin. */
    timing(origin = 0) {
      return {
        submittedMs: relative(turn.submittedAt, origin),
        firstProgressMs: relative(turn.firstProgressAt, origin),
        lastProgressMs: relative(turn.lastProgressAt, origin),
        completedMs: relative(turn.completedAt, origin),
        progressEvents: turn.progressEvents,
        stopReason: turn.stopReason,
        errorKind: turn.errorKind,
      };
    },

    state() {
      return {
        alive: this.alive,
        authenticated,
        authKind,
        hasSession: this.hasSession,
        listCap,
        loadSession: loadCap,
      };
    },

    async start() {
      if (child) throw new Error("already started");
      try {
        child = spawnChild({ cwd });
      } catch (error) {
        throw transportFailure(error);
      }
      if (!child) throw transportFailure(new Error("spawn returned no child"));

      exitPromise = new Promise((resolveExit) => {
        child.once("exit", () => {
          exited = true;
          rejectPending(new Error("Cursor ACP process exited"));
          resolveExit();
        });
      });
      // Node's spawn error carries executable paths; only its code reaches transportFailure.
      child.on("error", (error) => {
        if (child.pid == null) exited = true;
        rejectPending(error);
      });
      // EPIPE / EIO arrive asynchronously on the streams, not from write(). One idempotent
      // handler for every transport stream: readline re-emits stdout errors on its Interface,
      // which would be an uncaught exception without a listener, and once the Interface is
      // closed only the direct stdout listener remains.
      const breakTransport = (error) => {
        transportBroken = true;
        rejectPending(error);
      };
      child.stdin?.on("error", breakTransport);
      child.stdout?.on("error", breakTransport);
      child.stderr?.on("error", () => {});
      if (child.stdout) {
        lines = createInterface({ input: child.stdout });
        lines.on("error", breakTransport);
        lines.on("line", onLine);
      }
      child.stderr?.on("data", (chunk) => {
        stderrBytes += Buffer.byteLength(chunk);
      });
      return this;
    },

    async initialize() {
      const init = await send("initialize", {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: {
          name: "deskpet-concurrent-probe",
          title: "DeskPet concurrent ACP probe",
          version: "0.1.0",
        },
      });
      listCap = init?.agentCapabilities?.sessionCapabilities?.list !== undefined;
      loadCap = init?.agentCapabilities?.loadSession === true;
      return init;
    },

    async authenticate() {
      try {
        await send("authenticate", { methodId: "cursor_login" });
        authenticated = true;
        authKind = "ok";
        return { ok: true };
      } catch (error) {
        authenticated = false;
        authKind = categorizeProbeError(error).kind;
        throw error;
      }
    },

    /** Same shape as production `CursorAdapter`: `{ cwd, mcpServers: [] }`. */
    async createSession() {
      const result = await send("session/new", { cwd, mcpServers: [] });
      const id = result?.sessionId;
      if (typeof id !== "string" || !id) {
        throw Object.assign(new Error("malformed session/new result"), { rpc: { code: -32602 } });
      }
      sessionId = id;
      return { created: true };
    },

    /**
     * Send a prompt and resolve with its timing once it settles. Never rejects, so a prompt
     * started early can never become an unhandled rejection. The text is never logged.
     */
    async prompt(kind = "harmless", { timeoutMs } = {}) {
      turn = emptyTurn();
      turn.submittedAt = now();
      if (!sessionId) {
        turn.completedAt = now();
        turn.errorKind = "no-session";
        return turn;
      }
      const text = PROMPTS[kind] ?? PROMPTS.harmless;
      promptOpen = true;
      try {
        const result = await send("session/prompt", {
          sessionId,
          prompt: [{ type: "text", text }],
        }, { timeoutMs: timeoutMs ?? DEFAULT_PROMPT_TIMEOUT_MS });
        turn.stopReason = typeof result?.stopReason === "string" && result.stopReason ? result.stopReason : "missing";
      } catch (error) {
        turn.errorKind = categorizeProbeError(error).kind;
      } finally {
        promptOpen = false;
        turn.completedAt = now();
      }
      return turn;
    },

    /** ACP cancel is a notification. Only ever this client's own probe-created session. */
    cancelSession() {
      if (!sessionId) throw new Error("no session");
      writeLine({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } });
    },

    async listSessions(params = {}) {
      if (listCap !== true) {
        throw Object.assign(new Error("session/list not advertised"), { rpc: { code: -32601 } });
      }
      return send("session/list", params);
    },

    /**
     * Restore a probe session in this (fresh) process. Same shape as production:
     * `{ cwd, mcpServers: [], sessionId }`. Returns how many history events were replayed.
     */
    async loadSession(id) {
      if (loadCap !== true) {
        throw Object.assign(new Error("session/load not advertised"), { rpc: { code: -32601 } });
      }
      if (typeof id !== "string" || !id) throw new Error("no session id");
      if (sessionId) throw new Error("client already owns a session");
      loadingId = id;
      replayEvents = 0;
      try {
        await send("session/load", { cwd, mcpServers: [], sessionId: id });
        sessionId = id;
        return { replayEvents };
      } finally {
        loadingId = null;
      }
    },

    request: send,

    /**
     * Close stdin, wait for graceful exit, then force-kill only this child by handle.
     * Never uses image names or taskkill /T.
     */
    async dispose({ graceMs = 5_000, forceAfterMs = 3_000 } = {}) {
      if (stopped) {
        return { started: child != null, stdinClosed: true, gracefulMs: null, forced: false, exited, repeated: true };
      }
      stopped = true;
      if (!child) return { started: false, stdinClosed: false, gracefulMs: null, forced: false, exited: true };
      const alreadyExited = exited;
      let stdinClosed = false;
      try {
        child.stdin?.end();
        stdinClosed = true;
      } catch {
        stdinClosed = false;
      }

      const wait = async (ms) => {
        let timer = null;
        const winner = await Promise.race([
          exitPromise.then(() => "exit"),
          new Promise((resolveWait) => { timer = setTimeout(() => resolveWait("timeout"), ms); }),
        ]);
        clearTimeout(timer);
        return winner === "exit";
      };

      const finish = (result) => {
        try { lines?.close(); } catch { /* ignore */ }
        rejectPending(new Error("Cursor ACP process exited"));
        return result;
      };

      if (alreadyExited) {
        return finish({ started: true, stdinClosed, gracefulMs: null, forced: false, exited: true, exitedBeforeDispose: true });
      }

      const graceStart = now();
      if (await wait(graceMs)) {
        return finish({ started: true, stdinClosed, gracefulMs: now() - graceStart, forced: false, exited: true });
      }

      let forced = false;
      try {
        child.kill();
        forced = true;
      } catch { /* ignore */ }
      if (!(await wait(forceAfterMs))) {
        try { child.kill("SIGKILL"); } catch { /* ignore */ }
        await wait(500);
      }
      return finish({ started: true, stdinClosed, gracefulMs: null, forced, exited });
    },
  };
}
