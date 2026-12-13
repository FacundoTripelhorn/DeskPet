import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { systemProcesses } from "../process-identity.mjs";
import { QUERY_TIMEOUT_MS, queryProcesses } from "../process-query.mjs";
import {
  CallOutcome,
  ProcessEvent,
  TimedOp,
  WARM_UP_HOOK,
  WARM_UP_TIMEOUT_MS,
  timedProcesses,
  warmUpProcessQuery,
} from "./real-process-query.mjs";

const QUERY_PLATFORM = process.platform === "linux" || process.platform === "win32";
const COLD_START_MS = QUERY_TIMEOUT_MS + 1;

/**
 * A Windows PowerShell that has started but not answered yet (a cold start), as `spawn` returns it.
 * @returns {EventEmitter & { stdout: PassThrough, killed: boolean, kill(): void }}
 */
function coldPowerShell() {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), killed: false, kill() {} });
  child.kill = () => {
    child.killed = true;
  };
  return child;
}

/**
 * The product's Windows query, with `spawn` replaced by one that records the PowerShell it starts.
 * @param {ReturnType<typeof coldPowerShell>[]} started
 * @returns {import("./real-process-query.mjs").QueryFn}
 */
function windowsQueryWith(started) {
  const spawnImpl = () => {
    const child = coldPowerShell();
    started.push(child);
    return child;
  };
  return (request, options = {}) => queryProcesses(request, { ...options, platform: "win32", spawnImpl });
}

/** @returns {{ messages: string[], diagnostic(message: string): void }} */
function diagnostics() {
  /** @type {string[]} */
  const messages = [];
  return { messages, diagnostic: (message) => messages.push(message) };
}

test("a cold Windows PowerShell that answers after the product's query bound fails the product's query", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  /** @type {ReturnType<typeof coldPowerShell>[]} */
  const started = [];
  const query = windowsQueryWith(started)({ pids: [process.pid] });
  t.mock.timers.tick(QUERY_TIMEOUT_MS);
  await assert.rejects(query, /timed out/);
  assert.equal(started[0].killed, true);
});

test("the warm-up lets that cold start finish, past the product's query bound, and reports how long it took", async (t) => {
  if (!QUERY_PLATFORM) {
    t.skip(`no process query on ${process.platform}`);
    return;
  }
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  /** @type {ReturnType<typeof coldPowerShell>[]} */
  const started = [];
  const context = diagnostics();
  const warming = warmUpProcessQuery(context, windowsQueryWith(started));
  t.mock.timers.tick(COLD_START_MS);
  assert.equal(started.length, 1);
  assert.equal(started[0].killed, false, "still running past the product's own bound");
  const ended = new Promise((resolveEnd) => started[0].stdout.once(ProcessEvent.END, resolveEnd));
  started[0].stdout.end("END\r\n");
  await ended;
  started[0].emit(ProcessEvent.CLOSE, 0);
  assert.equal(await warming, COLD_START_MS);
  assert.equal(context.messages.length, 1);
  assert.match(context.messages[0], new RegExp(`warm-up .*: ${COLD_START_MS} ms$`));
});

test("the warm-up has its own bound, inside its hook's", async (t) => {
  if (!QUERY_PLATFORM) {
    t.skip(`no process query on ${process.platform}`);
    return;
  }
  t.mock.timers.enable({ apis: ["setTimeout"] });
  /** @type {ReturnType<typeof coldPowerShell>[]} */
  const started = [];
  const context = diagnostics();
  const warming = warmUpProcessQuery(context, windowsQueryWith(started));
  t.mock.timers.tick(WARM_UP_TIMEOUT_MS);
  await assert.rejects(warming, /timed out/);
  assert.equal(started[0].killed, true);
  assert.deepEqual(context.messages, []);
  assert.ok(WARM_UP_HOOK.timeout > WARM_UP_TIMEOUT_MS, "the query's own error fails the hook, not the hook's timeout");
});

test("timed process operations pass every call through and record where the time went", async () => {
  const timing = timedProcesses({
    ...systemProcesses,
    query: async () => {
      throw new Error("Process query timed out.");
    },
    bootId: async () => "boot",
  });
  assert.equal(await timing.ops.bootId(), "boot");
  await assert.rejects(timing.ops.query({ pids: [1] }), /timed out/);
  assert.deepEqual(timing.calls.map(({ op, outcome, error }) => ({ op, outcome, error })), [
    { op: TimedOp.BOOT_ID, outcome: CallOutcome.OK, error: undefined },
    { op: TimedOp.QUERY, outcome: CallOutcome.FAILED, error: "Process query timed out." },
  ]);
  assert.match(timing.summary(), /^bootId at \d+ ms took \d+ ms \(ok\); query at \d+ ms took \d+ ms \(failed: Process query timed out\.\)$/);
  assert.equal(timedProcesses().summary(), "no process query ran");
});
