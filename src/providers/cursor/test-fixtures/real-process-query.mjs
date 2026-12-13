/**
 * Test helpers for the tests that query real processes (Linux in the cloud, Windows on the Windows
 * runner) through the product's own process query.
 *
 * On Windows the query starts Windows PowerShell. The first Windows PowerShell started on a
 * freshly booted machine spends seconds starting up before it runs a line; every later one starts
 * in a fraction of a second. On the Windows runner that first start can pass the product's own
 * query bound (`QUERY_TIMEOUT_MS`), and the product then reports the identity as unverifiable, as
 * designed. A real-process test file therefore warms the query once, in a `before` hook with its
 * own bound, so its tests measure the product, not the runner's cold start.
 */
import { systemProcesses } from "../process-identity.mjs";
import { queryProcesses } from "../process-query.mjs";

/**
 * The bound for the warm-up query: the cold start of the first Windows PowerShell on a freshly
 * booted runner, with room to spare (every cold start measured there that finished took under
 * 8 s). A warm-up that passes it fails its hook with the product's own "timed out" error.
 */
export const WARM_UP_TIMEOUT_MS = 60_000;

/** Options for the `before` hook that warms the query: past the query's own bound, so its error is what fails the hook. */
export const WARM_UP_HOOK = Object.freeze({ timeout: WARM_UP_TIMEOUT_MS + 5_000 });

/** The child-process and stream events these tests wait for or emit. */
export const ProcessEvent = Object.freeze({
  EXIT: "exit",
  CLOSE: "close",
  END: "end",
});

/** The signal that ends a test's own child process: TerminateProcess on Windows, SIGKILL on POSIX. */
export const FORCE_SIGNAL = "SIGKILL";

/**
 * End a test's own child process, by its handle, if it is still running (cleanup after a test).
 * @param {import("node:child_process").ChildProcess} child
 */
export function stopIfRunning(child) {
  if (child.exitCode === null && child.signalCode === null) child.kill(FORCE_SIGNAL);
}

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
 * @typedef {{ pids?: number[], parentPids?: number[] }} QueryRequest
 * @typedef {(request: QueryRequest, options?: { timeoutMs?: number }) => Promise<unknown>} QueryFn
 * @typedef {{ diagnostic(message: string): void }} DiagnosticContext
 * @typedef {object} TimedCall
 * @property {string} op one of `TimedOp`
 * @property {number} startedMs when the call started, in ms since the helper was created
 * @property {number} ms how long it took
 * @property {string} outcome one of `CallOutcome`
 * @property {string} [error] the rejection's message, for a call that failed
 */

/** The product's query, typed here: its module is not type-checked yet, so its own inferred types are too narrow. */
const productQuery = /** @type {QueryFn} */ (/** @type {unknown} */ (queryProcesses));

/**
 * Run the product's query once for this process, allowing for a cold start, and report how long
 * it took. Resolves to that time in ms; rejects with the query's own error. A platform without a
 * process query has nothing to warm.
 * @param {DiagnosticContext} t
 * @param {QueryFn} [query]
 * @returns {Promise<number | null>}
 */
export async function warmUpProcessQuery(t, query = productQuery) {
  if (process.platform !== "linux" && process.platform !== "win32") return null;
  const started = Date.now();
  await query({ pids: [process.pid] }, { timeoutMs: WARM_UP_TIMEOUT_MS });
  const ms = Date.now() - started;
  t.diagnostic(`${process.platform} process query warm-up (the first in this test process): ${ms} ms`);
  return ms;
}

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
 * The platform process operations, unchanged, with every process query and boot-id read timed. A
 * test passes `ops` where the product takes its process operations and reports `summary()`, so a
 * slow or failed run says where its time went.
 * @param {typeof systemProcesses} [base]
 * @returns {{ ops: typeof systemProcesses, calls: TimedCall[], summary: () => string }}
 */
export function timedProcesses(base = systemProcesses) {
  const origin = Date.now();
  /** @type {TimedCall[]} */
  const calls = [];
  const ops = Object.freeze({
    ...base,
    /** @param {QueryRequest} request */
    query: (request) => timed(TimedOp.QUERY, () => base.query(request), calls, origin),
    bootId: () => timed(TimedOp.BOOT_ID, () => base.bootId(), calls, origin),
  });
  const summary = () => calls
    .map((call) => `${call.op} at ${call.startedMs} ms took ${call.ms} ms (${call.outcome}${call.error ? `: ${call.error}` : ""})`)
    .join("; ") || "no process query ran";
  return { ops, calls, summary };
}
