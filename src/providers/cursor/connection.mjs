import { transportFailure } from "./acp-errors.mjs";
import { wireChild } from "./acp-child.mjs";
import { createWaiter, dispatchToHandlers, parseRpcLine } from "./acp-request.mjs";
import {
  StopOutcome, abandonChild, boundedWait, endStdinQuietly, forceStop, graceThenKill, killQuietly, stopAbandoned,
} from "./acp-stop.mjs";
import { spawnCursorAgent } from "./launch.mjs";

const JSONRPC_VERSION = "2.0";
/** JSON-RPC "internal error": a handler threw while handling the agent's request. */
const INTERNAL_ERROR = -32603;
const DEFAULT_TIMEOUT_MS = 180_000;
const NOT_RUNNING = "Cursor ACP process is not running";
const STILL_RUNNING = "Cursor ACP process is still running";
const CLOSED = "Cursor ACP connection is closed";

/**
 * Bounded stop sequence: wait `graceMs` after stdin EOF, then kill and wait `killMs`, then force
 * and wait `forceMs`. Tests shorten these; DeskPet uses the defaults.
 */
export const STOP_TIMINGS = Object.freeze({ graceMs: 5_000, killMs: 3_000, forceMs: 3_000 });

/**
 * @typedef {import("./acp-stop.mjs").AgentChild} AgentChild
 * @typedef {import("./acp-request.mjs").Waiter} Waiter
 * @typedef {{ code: number | null, signal: string | null }} ChildExit
 * @typedef {import("./acp-request.mjs").RpcMessage} RpcMessage
 * @typedef {import("./acp-request.mjs").MessageHandler} MessageHandler
 * @typedef {{ idle?: boolean, onIdle?: () => unknown, terminateOnTimeout?: boolean }} RequestOptions
 * @typedef {{
 *   cwd?: string, spawnImpl?: (cwd: string) => AgentChild, timeoutMs?: number,
 *   onUnexpectedExit?: ((error: unknown) => void) | null, stopTimings?: Partial<typeof STOP_TIMINGS>,
 * }} ConnectionOptions
 */

export class AcpConnection {
  /** @param {ConnectionOptions} [options] */
  constructor({ cwd, spawnImpl = spawnCursorAgent, timeoutMs = DEFAULT_TIMEOUT_MS, onUnexpectedExit = null, stopTimings = {} } = {}) {
    // DeskPet always passes the folder; a test may leave it out so the child inherits its own.
    this.cwd = /** @type {string} */ (cwd);
    this.spawnImpl = spawnImpl;
    this.timeoutMs = timeoutMs;
    this.onUnexpectedExit = onUnexpectedExit;
    this.stopTimings = { ...STOP_TIMINGS, ...stopTimings };
    /** @type {AgentChild | null} */
    this.child = null;
    /** @type {import("node:readline").Interface | null} */
    this.lines = null;
    this.nextId = 1;
    /** @type {Map<number | string, Waiter>} */
    this.pending = new Map();
    /** @type {Set<MessageHandler>} */
    this.handlers = new Set();
    /** @type {Promise<ChildExit> | null} */
    this.exitPromise = null;
    this.closed = false;
    this.dead = false;
    this.expectingExit = false;
    this.lossNotified = false;
    this.exitSettled = false;
    /** @type {ReturnType<typeof setTimeout> | null} */
    this.killTimer = null;
    /**
     * Children dropped by `reset()` before their exit was seen. A guarded child only
     * reports "exit" once its agent is confirmed gone, so "killed" is not "gone": they stay here
     * until their exit arrives, and `dispose()` stops them too.
     * @type {Set<AgentChild>}
     */
    this.abandoned = new Set();
  }

  /** Whether every process this connection started has a confirmed exit. */
  get allExited() {
    if (this.abandoned.size > 0) return false;
    const child = this.child;
    if (!child || child.pid == null) return true;
    return this.exitSettled === true || typeof child.exitCode === "number" || typeof child.signalCode === "string";
  }

  /** Resolves once the current child and every abandoned one have exited. */
  whenAllExited() {
    /** @type {Promise<unknown>[]} */
    const exits = [...this.abandoned].map((child) => new Promise((resolveExit) => child.once("exit", resolveExit)));
    if (this.child && this.exitPromise && !this.exitSettled) exits.push(this.exitPromise);
    return Promise.all(exits).then(() => undefined);
  }

  get running() {
    return Boolean(this.child) && !this.dead && !this.closed && !this.exitSettled;
  }

  /** @returns {AgentChild} */
  start() {
    if (this.closed) throw new Error(CLOSED);
    if (this.dead) throw new Error(NOT_RUNNING);
    if (this.child) return this.child;
    const child = this.spawnImpl(this.cwd);
    this.child = child;
    this.exitSettled = false;
    this.lossNotified = false;
    wireChild(this, child);
    return child;
  }

  /**
   * Stop an idle child so the caller can handshake again.
   * This is an expected exit: it does not notify onUnexpectedExit.
   * reset() still refuses to drop a process that is running.
   */
  async releaseIdleProcess() {
    if (this.closed) throw new Error(CLOSED);
    const child = this.child;
    if (!child || this.dead || this.exitSettled) {
      this.reset();
      return;
    }
    this.expectingExit = true;
    this.failPending(new Error("Cursor ACP process stopped to recheck authentication"));
    endStdinQuietly(child);
    if (!this.exitSettled) {
      const finished = this.exitPromise ?? Promise.resolve();
      const outcome = await graceThenKill(this, child, { finished, graceMs: this.stopTimings.graceMs });
      if (outcome === StopOutcome.KILLED) await boundedWait(finished, this.stopTimings.killMs);
    }
    if (this.child && !this.dead && !this.exitSettled) throw new Error(STILL_RUNNING);
    this.reset();
  }

  /**
   * Drop a dead child so the next request can start a new process.
   * Never called from the exit path; the caller decides when to recover.
   */
  reset() {
    if (this.closed) throw new Error(CLOSED);
    if (this.child && !this.dead && !this.exitSettled) throw new Error(STILL_RUNNING);
    this.clearKillTimer();
    this.detachIo();
    if (this.child && !this.exitSettled) abandonChild(this.abandoned, this.child);
    this.child = null;
    this.dead = false;
    this.lossNotified = false;
    this.exitSettled = false;
    this.expectingExit = false;
    this.exitPromise = null;
    this.nextId = 1;
    this.pending.clear();
  }

  /** @param {unknown} error */
  notifyLoss(error) {
    transportFailure(error);
    this.dead = true;
    this.failPending(error);
    if (this.expectingExit || this.lossNotified) return;
    this.lossNotified = true;
    this.onUnexpectedExit?.(error);
  }

  detachIo() {
    if (!this.lines) return;
    this.lines.removeAllListeners();
    try {
      this.lines.close();
    } catch {
      // The reader may already be closed; it has no listeners left either way.
    }
    this.lines = null;
  }

  clearKillTimer() {
    if (!this.killTimer) return;
    clearTimeout(this.killTimer);
    this.killTimer = null;
  }

  /** @param {MessageHandler} handler */
  on(handler) {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  /** @param {string} line */
  onLine(line) {
    const message = parseRpcLine(line);
    if (message?.method) {
      dispatchToHandlers(this.handlers, message, (id) => this.respondError(id, INTERNAL_ERROR, "Cursor adapter failed to handle the request"));
      return;
    }
    if (message?.id == null || !("result" in message || "error" in message)) return;
    const waiter = this.pending.get(message.id);
    if (!waiter) return;
    this.pending.delete(message.id);
    if (message.error) waiter.reject(message.error);
    else waiter.resolve(message.result);
  }

  /**
   * Real agent messages reset an idle session/prompt timer.
   * Returns true when that timer had already reported a stall.
   */
  noteActivity() {
    let resumed = false;
    for (const waiter of this.pending.values()) {
      if (waiter.noteActivity()) resumed = true;
    }
    return resumed;
  }

  /** @param {string} method @param {unknown} params @param {number} [timeoutMs] @param {RequestOptions} [options] @returns {Promise<unknown>} */
  request(method, params, timeoutMs = this.timeoutMs, options = {}) {
    if (this.closed || this.dead) return Promise.reject(transportFailure(new Error(NOT_RUNNING)));
    let child;
    try {
      child = this.start();
    } catch (error) {
      return Promise.reject(transportFailure(error));
    }
    const id = this.nextId++;
    // Read-only discovery (session/list) must reject on stall without killing the shared child:
    // a later send/resume may already be using that process.
    const terminateOnTimeout = options.terminateOnTimeout !== false;
    return new Promise((resolveResult, rejectResult) => {
      const waiter = createWaiter({
        method, timeoutMs, idle: options.idle === true, onIdle: options.onIdle,
        isPending: () => this.pending.has(id),
        forget: () => this.pending.delete(id),
        onTimeout: () => {
          if (terminateOnTimeout && !this.dead && !this.closed) killQuietly(child);
        },
      }, resolveResult, rejectResult);
      this.pending.set(id, waiter);
      try {
        this.writeLine(child, { jsonrpc: JSONRPC_VERSION, id, method, params });
      } catch (error) {
        this.pending.delete(id);
        waiter.abort(error);
      }
    });
  }

  /** @param {string} method @param {unknown} params */
  notify(method, params) {
    this.writeLine(this.requireChild(), { jsonrpc: JSONRPC_VERSION, method, params });
  }

  /** @param {number | string} id @param {unknown} result */
  respond(id, result) {
    this.writeLine(this.requireChild(), { jsonrpc: JSONRPC_VERSION, id, result });
  }

  /** @param {number | string} id @param {number} code @param {string} message */
  respondError(id, code, message) {
    this.writeLine(this.requireChild(), { jsonrpc: JSONRPC_VERSION, id, error: { code, message } });
  }

  requireChild() {
    const child = this.child;
    if (!child || this.dead || this.closed || this.exitSettled || !child.stdin?.writable) throw new Error(NOT_RUNNING);
    return child;
  }

  /** @param {AgentChild} child @param {RpcMessage} message */
  writeLine(child, message) {
    const stdin = child?.stdin;
    if (!stdin || stdin.destroyed || stdin.writable === false) throw transportFailure(new Error(NOT_RUNNING));
    stdin.write(`${JSON.stringify(message)}\n`);
  }

  /** @param {unknown} error */
  failPending(error) {
    const waiters = [...this.pending.values()];
    this.pending.clear();
    for (const waiter of waiters) waiter.reject(error);
  }

  async dispose() {
    const child = this.child;
    if (!(this.closed && !child)) {
      this.expectingExit = true;
      this.closed = true;
      this.failPending(new Error("Cursor ACP connection disposed"));
    }
    if (child) {
      endStdinQuietly(child);
      const finished = this.exitPromise ?? Promise.resolve();
      const outcome = await graceThenKill(this, child, { finished, graceMs: this.stopTimings.graceMs });
      if (outcome === StopOutcome.KILLED) await forceStop(child, finished, this.stopTimings);
      this.detachIo();
      this.dead = true;
    }
    await stopAbandoned(this.abandoned, this.stopTimings.forceMs);
  }

  /** Ask every abandoned child to stop again and wait (bounded) for the confirmed exits. */
  stopAbandoned() {
    return stopAbandoned(this.abandoned, this.stopTimings.forceMs);
  }
}
