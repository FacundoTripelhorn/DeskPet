import { requestFailure, transportFailure } from "./acp-errors.mjs";

/**
 * One request waiting for its answer, and its timer. A normal request fails on timeout; an idle
 * request (a turn) reports a stall once instead and keeps waiting, and real agent messages re-arm
 * its timer.
 */

/**
 * @typedef {{
 *   resolve: (result: unknown) => void,
 *   reject: (error: unknown) => void,
 *   noteActivity: () => boolean, abort: (error: unknown) => void,
 * }} Waiter
 * @typedef {{ jsonrpc?: string, id?: number | string | null, method?: string, params?: unknown, result?: unknown, error?: unknown }} RpcMessage
 * @typedef {(message: RpcMessage) => void} MessageHandler
 * @typedef {{
 *   method: string, timeoutMs: number, idle: boolean, onIdle?: () => unknown,
 *   isPending: () => boolean, forget: () => void, onTimeout: () => void,
 * }} WaiterSpec
 * @typedef {(value: unknown) => void} Settle
 */

/**
 * Whether a stall was reported. `false` from `onIdle` means the silence is expected (the agent
 * waits on a person), so the caller keeps watching instead.
 * @param {(() => unknown) | undefined} onIdle
 */
function reportStall(onIdle) {
  try {
    return onIdle?.() !== false;
  } catch {
    // A stall notice must not reject the turn or kill the agent: it still counts as reported.
    return true;
  }
}

/** @param {WaiterSpec} spec @param {Settle} resolveResult @param {Settle} rejectResult @returns {Waiter} */
export function createWaiter(spec, resolveResult, rejectResult) {
  let settled = false;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;
  let idleNotified = false;
  /** @param {Settle} callback @param {unknown} value */
  const finish = (callback, value) => {
    if (settled) return;
    settled = true;
    if (timer) clearTimeout(timer);
    callback(value);
  };
  const stall = () => {
    if (idleNotified) return;
    if (reportStall(spec.onIdle)) idleNotified = true;
    else arm();
  };
  const expire = () => {
    timer = null;
    if (settled || !spec.isPending()) return;
    if (spec.idle) {
      stall();
      return;
    }
    spec.forget();
    finish(rejectResult, transportFailure(new Error(`Timeout waiting for ${spec.method} after ${spec.timeoutMs}ms`)));
    spec.onTimeout();
  };
  function arm() {
    if (timer) clearTimeout(timer);
    if (!(spec.timeoutMs > 0)) return;
    timer = setTimeout(expire, spec.timeoutMs);
  }
  arm();
  return {
    noteActivity: () => {
      if (settled || !spec.idle) return false;
      const resumed = idleNotified;
      idleNotified = false;
      arm();
      return resumed;
    },
    resolve: (result) => finish(resolveResult, result),
    reject: (error) => finish(rejectResult, requestFailure(error)),
    /** The request never reached the agent: fail with the write's own error. */
    abort: (error) => finish(rejectResult, error),
  };
}

/** One line of the agent's stdout, or null when it is not JSON-RPC (a stray log line). @param {string} line @returns {RpcMessage | null} */
export function parseRpcLine(line) {
  if (!line.trim()) return null;
  try {
    const message = JSON.parse(line);
    return message && typeof message === "object" ? message : null;
  } catch {
    // Not JSON: nothing to route.
    return null;
  }
}

/**
 * A request or notification from the agent, to every handler. A handler that throws on a request
 * gets it answered with an error, so the agent is not left waiting.
 * @param {Iterable<MessageHandler>} handlers @param {RpcMessage} message @param {(id: number | string) => void} answerError
 */
export function dispatchToHandlers(handlers, message, answerError) {
  for (const handler of handlers) {
    try {
      handler(message);
    } catch {
      if (message.id == null) continue;
      try {
        answerError(message.id);
      } catch {
        // The process is already gone, so the request cannot be answered.
      }
    }
  }
}
