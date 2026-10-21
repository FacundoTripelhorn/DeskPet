import assert from "node:assert/strict";
import test from "node:test";
import { createPendingSignal } from "./pending-signal.mjs";

/** A controllable stand-in for queueMicrotask. */
function deferred() {
  const queue = [];
  return { defer: (callback) => queue.push(callback), run: () => { while (queue.length) queue.shift()(); }, queue };
}

test("a signal with a listener is delivered at once", () => {
  const signal = createPendingSignal();
  const got = [];
  signal.subscribe(() => got.push("focus"));
  signal.fire();
  assert.deepEqual(got, ["focus"]);
  assert.equal(signal.pending, false);
});

test("a signal before any listener waits, and is not delivered synchronously inside subscribe", () => {
  const timing = deferred();
  const signal = createPendingSignal({ defer: timing.defer });
  signal.fire();
  signal.fire();
  assert.equal(signal.pending, true);
  const got = [];
  signal.subscribe(() => got.push("focus"));
  assert.deepEqual(got, [], "not inside the subscriber's own call (a React effect)");
  timing.run();
  assert.deepEqual(got, ["focus"], "delivered once; repeats collapsed");
  assert.equal(signal.pending, false);
});

test("StrictMode's setup, cleanup, setup keeps a pending signal for the second listener (Codex P2)", () => {
  const timing = deferred();
  const signal = createPendingSignal({ defer: timing.defer });
  signal.fire();
  const got = [];
  const first = signal.subscribe(() => got.push("first"));
  first();
  signal.subscribe(() => got.push("second"));
  timing.run();
  assert.deepEqual(got, ["second"]);
  assert.equal(signal.pending, false);
});

test("a listener removed before the hand-off leaves the signal pending for the next one", () => {
  const timing = deferred();
  const signal = createPendingSignal({ defer: timing.defer });
  signal.fire();
  const stop = signal.subscribe(() => assert.fail("removed listener must not run"));
  stop();
  timing.run();
  assert.equal(signal.pending, true);
  const got = [];
  signal.subscribe(() => got.push("later"));
  timing.run();
  assert.deepEqual(got, ["later"]);
});

test("the default hand-off is a microtask", async () => {
  const signal = createPendingSignal();
  signal.fire();
  const got = [];
  signal.subscribe(() => got.push("focus"));
  assert.deepEqual(got, []);
  await Promise.resolve();
  assert.deepEqual(got, ["focus"]);
});
