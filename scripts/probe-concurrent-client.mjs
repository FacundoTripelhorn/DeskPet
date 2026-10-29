/**
 * One ACP child for the concurrent-sessions probe.
 * Tracks JSON-RPC by request id; denies tool permissions; never echoes private data.
 */

import { createInterface } from "node:readline";
import {
  formatNotify,
  transportFailure,
} from "./probe-concurrent-sanitize.mjs";

const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
const HARMLESS_PROMPT =
  "Reply with exactly the single word READY. Do not use tools, do not read or write files, do not run shell commands.";
const SLOW_PROMPT =
  "Count from 1 to 15 in your reply, one number per short sentence. Do not use tools, do not read or write files, do not run shell commands.";

export { HARMLESS_PROMPT, SLOW_PROMPT };

/**
 * @param {object} options
 * @param {string} options.label - "A" or "B"
 * @param {string} options.cwd - absolute temp working directory for this process
 * @param {(opts: { cwd: string }) => import("node:child_process").ChildProcess} options.spawnChild
 * @param {number} [options.requestTimeoutMs]
 * @param {(line: string) => void} [options.onLog]
 * @param {() => number} [options.now]
 */
export function createAcpProbeClient(options) {
  const label = options.label;
  const cwd = options.cwd;
  const spawnChild = options.spawnChild;
  const requestTimeoutMs = Number.isFinite(options.requestTimeoutMs)
    ? options.requestTimeoutMs
    : DEFAULT_REQUEST_TIMEOUT_MS;
  const onLog = typeof options.onLog === "function" ? options.onLog : () => {};
  const now = typeof options.now === "function" ? options.now : () => Date.now();

  let child = null;
  let nextId = 1;
  const pending = new Map();
  let stopped = false;
  let stderrBytes = 0;
  let startedAt = 0;
  let authenticated = false;
  let sessionId = null;
  let listCap = null;
  let loadSession = false;
  let authKind = "none";
  let firstActivityAt = null;
  let promptSubmittedAt = null;
  let promptCompletedAt = null;
  let stopReason = null;
  let promptErrorKind = null;
  let lines = null;
  const permissionDenials = { count: 0 };

  function relative(ms) {
    return Number.isFinite(ms) && startedAt ? ms - startedAt : null;
  }

  function rejectPending(error) {
    const failure = error?.transportError ? error : transportFailure(error);
    for (const waiter of pending.values()) {
      try { waiter.reject(failure); } catch { /* ignore */ }
    }
    pending.clear();
  }

  function respondPermission(id) {
    permissionDenials.count += 1;
    try {
      child.stdin.write(`${JSON.stringify({
        jsonrpc: "2.0",
        id,
        result: { outcome: { outcome: "cancelled" } },
      })}\n`);
    } catch {
      /* ignore — process may already be gone */
    }
  }

  function handleAgentRequest(message) {
    if (message.id == null) return;
    if (message.method === "session/request_permission") {
      respondPermission(message.id);
      onLog(`process.${label} permission=denied`);
      return;
    }
    if (message.method === "cursor/ask_question") {
      try {
        child.stdin.write(`${JSON.stringify({
          jsonrpc: "2.0",
          id: message.id,
          result: { outcome: { outcome: "skipped", reason: "probe skips interactive questions" } },
        })}\n`);
      } catch { /* ignore */ }
      return;
    }
    if (message.method === "cursor/create_plan") {
      try {
        child.stdin.write(`${JSON.stringify({
          jsonrpc: "2.0",
          id: message.id,
          result: { outcome: { outcome: "rejected", reason: "probe rejects plans" } },
        })}\n`);
      } catch { /* ignore */ }
      return;
    }
    try {
      child.stdin.write(`${JSON.stringify({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32601, message: "probe does not handle this method" },
      })}\n`);
    } catch { /* ignore */ }
  }

  function onLine(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    // Agent→client requests can reuse numeric ids that the client already has pending.
    // Route anything with a method first so a permission request never settles a prompt.
    if (typeof message.method === "string" && message.method) {
      if (!firstActivityAt && (message.method === "session/update" || message.method === "session/request_permission")) {
        firstActivityAt = now();
      }
      const note = formatNotify(message.method);
      if (note) onLog(`process.${label} ${note}`);
      if (message.id != null) handleAgentRequest(message);
      return;
    }
    if (message.id != null && pending.has(message.id)) {
      const waiter = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) {
        const err = Object.assign(new Error(message.error.message || "rpc error"), { rpc: message.error });
        waiter.reject(err);
      } else {
        waiter.resolve(message.result);
      }
    }
  }

  function send(method, params = {}, { timeoutMs } = {}) {
    if (!child || child.killed || stopped) {
      return Promise.reject(transportFailure(new Error("Cursor ACP process is not running")));
    }
    const id = nextId++;
    const message = { jsonrpc: "2.0", id, method, params };
    const limit = Number.isFinite(timeoutMs) ? timeoutMs : requestTimeoutMs;
    return new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`timeout waiting for ${method}`));
      }, limit);
      pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolvePromise(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      try {
        child.stdin.write(`${JSON.stringify(message)}\n`);
      } catch (error) {
        pending.delete(id);
        clearTimeout(timer);
        reject(transportFailure(error));
      }
    });
  }

  function notify(method, params = {}) {
    if (!child || child.killed || stopped) {
      throw transportFailure(new Error("Cursor ACP process is not running"));
    }
    try {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
    } catch (error) {
      throw transportFailure(error);
    }
  }

  return {
    label,
    get cwd() { return cwd; },
    get pid() { return child?.pid ?? null; },
    get alive() {
      return Boolean(child && !child.killed && !stopped && child.exitCode == null && !child.exited);
    },
    get authenticated() { return authenticated; },
    get hasSession() { return typeof sessionId === "string" && sessionId.length > 0; },
    get sessionId() { return sessionId; },
    get listCap() { return listCap; },
    /** Advertised ACP loadSession capability (boolean). Distinct from loadSession(). */
    get supportsLoadSession() { return loadSession; },
    get authKind() { return authKind; },
    get stderrBytes() { return stderrBytes; },
    get permissionDenials() { return permissionDenials.count; },
    get startedAt() { return startedAt; },

    timing() {
      return {
        submittedMs: relative(promptSubmittedAt),
        firstActivityMs: relative(firstActivityAt),
        completedMs: relative(promptCompletedAt),
        stopReason,
        errorKind: promptErrorKind,
      };
    },

    state() {
      return {
        alive: this.alive,
        authenticated,
        authKind,
        hasSession: this.hasSession,
        listCap,
        loadSession,
      };
    },

    async start() {
      if (child) throw new Error("already started");
      startedAt = now();
      try {
        child = spawnChild({ cwd });
      } catch (error) {
        throw transportFailure(error);
      }
      if (!child) throw transportFailure(new Error("spawn returned no child"));

      child.on("error", (error) => rejectPending(error));
      child.on("exit", () => {
        if (pending.size > 0) rejectPending(new Error("Cursor ACP process exited"));
      });

      lines = createInterface({ input: child.stdout });
      lines.on("line", onLine);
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
      loadSession = init?.agentCapabilities?.loadSession === true;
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
        authKind = "auth-required";
        throw error;
      }
    },

    async createSession() {
      const result = await send("session/new", { cwd });
      const id = result?.sessionId;
      if (typeof id !== "string" || !id) {
        throw new Error("session/new returned no sessionId");
      }
      sessionId = id;
      return { created: true };
    },

    /**
     * Send a prompt. Does not include the prompt text in any log.
     * @param {"harmless"|"slow"|string} kindOrText
     */
    async prompt(kindOrText = "harmless", { timeoutMs } = {}) {
      if (!sessionId) throw new Error("no session");
      const text = kindOrText === "slow"
        ? SLOW_PROMPT
        : kindOrText === "harmless"
          ? HARMLESS_PROMPT
          : typeof kindOrText === "string"
            ? kindOrText
            : HARMLESS_PROMPT;
      firstActivityAt = null;
      promptSubmittedAt = now();
      promptCompletedAt = null;
      stopReason = null;
      promptErrorKind = null;
      try {
        const result = await send("session/prompt", {
          sessionId,
          prompt: [{ type: "text", text }],
        }, { timeoutMs: timeoutMs ?? 120_000 });
        promptCompletedAt = now();
        if (!firstActivityAt) firstActivityAt = promptCompletedAt;
        stopReason = typeof result?.stopReason === "string" ? result.stopReason : "unknown";
        return result;
      } catch (error) {
        promptCompletedAt = now();
        promptErrorKind = /timeout/i.test(error?.message || "") ? "timeout" : "rpc-error";
        throw error;
      }
    },

    /** ACP cancel is a notification (no response id). */
    cancelSession() {
      if (!sessionId) throw new Error("no session");
      notify("session/cancel", { sessionId });
    },

    async listSessions(params = {}) {
      if (listCap !== true) {
        const err = Object.assign(new Error("session/list not advertised"), { rpc: { code: -32601 } });
        throw err;
      }
      return send("session/list", params);
    },

    async loadSession(id = sessionId) {
      if (loadSession !== true) {
        const err = Object.assign(new Error("session/load not advertised"), { rpc: { code: -32601 } });
        throw err;
      }
      if (typeof id !== "string" || !id) throw new Error("no session id");
      return send("session/load", { sessionId: id, cwd });
    },

    request: send,

    /**
     * Close stdin, wait for graceful exit, then force-kill only this child by handle.
     * Never uses image names or taskkill /T.
     */
    async dispose({ graceMs = 5_000, forceAfterMs = 3_000 } = {}) {
      if (stopped) {
        return { stdinClosed: true, gracefulMs: null, forced: false, exited: true };
      }
      stopped = true;
      let stdinClosed = false;
      let gracefulMs = null;
      let forced = false;
      let exited = false;

      const exitPromise = new Promise((resolveExit) => {
        if (!child) {
          resolveExit({ already: true });
          return;
        }
        if (child.exitCode != null || child.exited) {
          exited = true;
          resolveExit({ already: true });
          return;
        }
        const onExit = () => {
          exited = true;
          resolveExit({ already: false });
        };
        child.once("exit", onExit);
      });

      try {
        child?.stdin?.end();
        stdinClosed = true;
      } catch {
        stdinClosed = false;
      }

      const graceStart = now();
      const graceWinner = await Promise.race([
        exitPromise.then(() => "exit"),
        new Promise((r) => setTimeout(() => r("timeout"), graceMs)),
      ]);
      if (graceWinner === "exit") {
        gracefulMs = now() - graceStart;
        try { lines?.close(); } catch { /* ignore */ }
        rejectPending(new Error("Cursor ACP process exited"));
        return { stdinClosed, gracefulMs, forced: false, exited: true };
      }

      try {
        child?.kill();
        forced = true;
      } catch { /* ignore */ }

      const forceWinner = await Promise.race([
        exitPromise.then(() => "exit"),
        new Promise((r) => setTimeout(() => r("timeout"), forceAfterMs)),
      ]);
      if (forceWinner !== "exit") {
        try { child?.kill("SIGKILL"); } catch { /* ignore */ }
        await Promise.race([
          exitPromise,
          new Promise((r) => setTimeout(r, 500)),
        ]);
      }
      gracefulMs = null;
      try { lines?.close(); } catch { /* ignore */ }
      rejectPending(new Error("Cursor ACP process exited"));
      return { stdinClosed, gracefulMs, forced, exited: exited || Boolean(child?.exited) || child?.exitCode != null };
    },
  };
}
