/**
 * Test helper: the real platform process operations (`systemProcesses`), unchanged, with every
 * process query and boot-id read timed. A real-platform test passes `ops` where the product takes
 * its process operations and reports `summary()`, so a slow run says where its time went.
 */
import { systemProcesses } from "../process-identity.mjs";

/** The timed operations, by the name they have in `systemProcesses`. */
export const TimedOp = Object.freeze({
  QUERY: "query",
  BOOT_ID: "bootId",
});

/** How a timed call ended. */
export const CallOutcome = Object.freeze({
  OK: "ok",
  FAILED: "failed",
});

/**
 * @typedef {object} TimedCall
 * @property {string} op one of `TimedOp`
 * @property {number} startedMs when the call started, in ms since the helper was created
 * @property {number} ms how long it took
 * @property {string} outcome one of `CallOutcome`
 * @property {string} [error] the rejection's message, for a call that failed
 */

/**
 * @template T
 * @param {string} op
 * @param {() => Promise<T>} call
 * @param {TimedCall[]} calls
 * @param {number} origin
 * @returns {Promise<T>}
 */
async function timed(op, call, calls, origin) {
  const started = Date.now();
  /** @type {TimedCall} */
  const record = { op, startedMs: started - origin, ms: 0, outcome: CallOutcome.OK };
  calls.push(record);
  try {
    return await call();
  } catch (error) {
    record.outcome = CallOutcome.FAILED;
    record.error = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    record.ms = Date.now() - started;
  }
}

/**
 * @returns {{ ops: typeof systemProcesses, calls: TimedCall[], summary: () => string }}
 */
export function timedProcesses() {
  const origin = Date.now();
  /** @type {TimedCall[]} */
  const calls = [];
  const ops = Object.freeze({
    ...systemProcesses,
    /** @param {{ pids?: number[], parentPids?: number[] }} request */
    query: (request) => timed(TimedOp.QUERY, () => systemProcesses.query(request), calls, origin),
    bootId: () => timed(TimedOp.BOOT_ID, () => systemProcesses.bootId(), calls, origin),
  });
  const summary = () => calls
    .map((call) => `${call.op} at ${call.startedMs} ms took ${call.ms} ms (${call.outcome}${call.error ? `: ${call.error}` : ""})`)
    .join("; ") || "no process query ran";
  return { ops, calls, summary };
}
