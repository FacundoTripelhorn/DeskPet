import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { isSnapshot, subscribeSnapshot } from "./snapshot-subscription.mjs";

/** A snapshot as far as the renderer checks it: an object with a phase. */
const snap = (phase, extra = {}) => ({ phase, ...extra });

/**
 * A stand-in for a preload bridge: `getSnapshot` returns a promise the test settles by hand,
 * and `publish` delivers a live snapshot to every registered listener, like main's broadcast.
 */
function fakeSource() {
  const listeners = new Set();
  const requests = [];
  const order = [];
  return {
    listeners,
    requests,
    order,
    getSnapshot() {
      order.push("getSnapshot");
      let resolve;
      let reject;
      const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      });
      requests.push({ resolve: (snapshot) => resolve({ ok: true, snapshot }), result: resolve, reject });
      return promise;
    },
    onSnapshot(callback) {
      order.push("onSnapshot");
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
    publish(snapshot) {
      for (const listener of [...listeners]) listener(snapshot);
    },
  };
}

/** Let settled promises run their callbacks. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** What a page would show: the last snapshot applied. */
function page() {
  const applied = [];
  return {
    applied,
    apply: (snapshot) => applied.push(snapshot),
    get shown() {
      return applied.at(-1) ?? null;
    },
  };
}

test("the listener is registered before the initial snapshot is requested", () => {
  const source = fakeSource();
  subscribeSnapshot(source, () => undefined);
  assert.deepEqual(source.order, ["onSnapshot", "getSnapshot"]);
  assert.equal(source.listeners.size, 1);
});

test("with no live event, the initial snapshot is shown", async () => {
  const source = fakeSource();
  const view = page();
  subscribeSnapshot(source, view.apply);
  assert.equal(view.shown, null);
  source.requests[0].resolve(snap("idle"));
  await flush();
  assert.deepEqual(view.applied, [snap("idle")]);
});

test("a live snapshot wins over an older initial response that resolves last (Issue #35)", async () => {
  const source = fakeSource();
  const view = page();
  subscribeSnapshot(source, view.apply);
  source.publish(snap("working", { text: "streamed" }));
  source.requests[0].resolve(snap("idle"));
  await flush();
  assert.deepEqual(view.applied, [snap("working", { text: "streamed" })], "the stale response is never applied");
  source.publish(snap("completed"));
  assert.deepEqual(view.shown, snap("completed"), "later live snapshots still apply");
});

test("an older event delivered after subscribing is corrected by the publish that follows (Codex review)", async () => {
  // main's did-finish-load snapshot was sent before the page subscribed but is delivered just after.
  // History then changes the controller; the response reads that change before History publishes.
  const source = fakeSource();
  const view = page();
  subscribeSnapshot(source, view.apply);
  source.publish(snap("idle", { history: "loading" }));
  source.requests[0].resolve(snap("idle", { history: "partly loaded" }));
  await flush();
  assert.deepEqual(view.shown, snap("idle", { history: "loading" }), "the response is not applied over an event");
  // The controller publishes after every change a page can see; that publish arrives after the reply.
  source.publish(snap("idle", { history: "loaded" }));
  assert.deepEqual(view.shown, snap("idle", { history: "loaded" }), "the page ends on the latest published state");
});

test("a live snapshot published between subscribing and the request is not lost", async () => {
  const source = fakeSource();
  const view = page();
  const realGet = source.getSnapshot.bind(source);
  // Main broadcasts at the moment the request is being made.
  source.getSnapshot = () => {
    source.publish(snap("working"));
    return realGet();
  };
  subscribeSnapshot(source, view.apply);
  source.requests[0].resolve(snap("idle"));
  await flush();
  assert.deepEqual(view.applied, [snap("working")]);
});

test("after unmount, a late initial response and late events apply nothing", async () => {
  const source = fakeSource();
  const view = page();
  const stop = subscribeSnapshot(source, view.apply);
  stop();
  assert.equal(source.listeners.size, 0, "the listener is removed");
  source.requests[0].resolve(snap("idle"));
  source.publish(snap("working"));
  await flush();
  assert.deepEqual(view.applied, []);
  stop();
  assert.equal(source.listeners.size, 0, "cleanup is safe to repeat");
});

test("a listener the bridge still calls after cleanup applies nothing", async () => {
  const source = fakeSource();
  let captured;
  source.onSnapshot = (callback) => {
    captured = callback;
    return () => undefined; // a bridge that fails to unsubscribe
  };
  const view = page();
  const stop = subscribeSnapshot(source, view.apply);
  stop();
  captured(snap("working"));
  source.requests[0].resolve(snap("idle"));
  await flush();
  assert.deepEqual(view.applied, []);
});

test("StrictMode setup, cleanup, setup: one listener, and the first request never applies", async () => {
  const source = fakeSource();
  const view = page();
  const first = subscribeSnapshot(source, view.apply);
  first();
  const second = subscribeSnapshot(source, view.apply);
  assert.equal(source.listeners.size, 1, "no duplicate listener");
  assert.equal(source.requests.length, 2);

  // The second request answers first; the first one's stale answer comes last.
  source.requests[1].resolve(snap("working"));
  await flush();
  source.requests[0].resolve(snap("idle"));
  await flush();
  assert.deepEqual(view.applied, [snap("working")]);

  source.publish(snap("completed"));
  assert.deepEqual(view.applied, [snap("working"), snap("completed")], "each live snapshot applies once");
  second();
  assert.equal(source.listeners.size, 0);
});

test("repeated subscriptions each start fresh and never leak listeners", async () => {
  const source = fakeSource();
  for (let round = 0; round < 5; round += 1) {
    const view = page();
    const stop = subscribeSnapshot(source, view.apply);
    assert.equal(source.listeners.size, 1);
    source.requests[round].resolve(snap(`round-${round}`));
    await flush();
    assert.deepEqual(view.applied, [snap(`round-${round}`)]);
    stop();
  }
  assert.equal(source.listeners.size, 0);
});

test("a rejected initial request is handled and live snapshots still apply", async () => {
  const source = fakeSource();
  const view = page();
  subscribeSnapshot(source, view.apply);
  source.requests[0].reject(new Error("IPC handler failed"));
  await flush(); // an unhandled rejection would fail this test run
  assert.deepEqual(view.applied, []);
  source.publish(snap("disconnected"));
  assert.deepEqual(view.applied, [snap("disconnected")]);
});

test("a rejection after unmount is still handled", async () => {
  const source = fakeSource();
  const stop = subscribeSnapshot(source, () => assert.fail("nothing applies"));
  stop();
  source.requests[0].reject(new Error("window closed"));
  await flush();
});

test("a getSnapshot that throws synchronously still leaves the live listener working", async () => {
  const source = fakeSource();
  source.getSnapshot = () => {
    throw new Error("bridge unavailable");
  };
  const view = page();
  const stop = subscribeSnapshot(source, view.apply);
  await flush();
  source.publish(snap("idle"));
  assert.deepEqual(view.applied, [snap("idle")]);
  stop();
  assert.equal(source.listeners.size, 0);
});

test("an unsuccessful or malformed initial response applies nothing", async () => {
  for (const result of [{ ok: false, error: "nope" }, { ok: true }, { ok: true, snapshot: null }, { ok: true, snapshot: {} }, undefined, null]) {
    const source = fakeSource();
    const view = page();
    subscribeSnapshot(source, view.apply);
    source.requests[0].result(result);
    await flush();
    assert.deepEqual(view.applied, [], JSON.stringify(result));
  }
});

test("a malformed live event is ignored and does not block the initial snapshot", async () => {
  const source = fakeSource();
  const view = page();
  subscribeSnapshot(source, view.apply);
  source.publish(null);
  source.publish("working");
  source.publish({ text: "no phase" });
  source.requests[0].resolve(snap("idle"));
  await flush();
  assert.deepEqual(view.applied, [snap("idle")]);
});

test("pet and panel stay consistent through rapid working, completed and disconnected states", async () => {
  const source = fakeSource();
  const pet = page();
  const panel = page();
  subscribeSnapshot(source, pet.apply);
  source.publish(snap("working", { n: 1 }));
  subscribeSnapshot(source, panel.apply);
  const sequence = [snap("working", { n: 2 }), snap("completed", { n: 3 }), snap("working", { n: 4 }), snap("disconnected", { n: 5 })];
  for (const next of sequence) source.publish(next);
  // Both initial responses were computed before the burst and arrive after it, out of order.
  source.requests[1].resolve(snap("working", { n: 1 }));
  source.requests[0].resolve(snap("idle", { n: 0 }));
  await flush();
  assert.deepEqual(pet.shown, snap("disconnected", { n: 5 }));
  assert.deepEqual(panel.shown, pet.shown, "both pages show the same, newest state");
  assert.deepEqual(panel.applied, sequence, "the panel never went back to an older state");
});

test("isSnapshot keeps the existing shape check", () => {
  assert.equal(isSnapshot(snap("idle")), true);
  for (const value of [null, undefined, "idle", 1, {}, { status: "idle" }]) assert.equal(isSnapshot(value), false);
});

test("useSnapshot delegates to the ordered subscription and keeps the narrow bridge", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const hook = readFileSync(path.join(here, "use-snapshot.ts"), "utf8");
  assert.match(hook, /return subscribeSnapshot</, "the effect returns the subscription's cleanup");
  assert.doesNotMatch(hook, /\.getSnapshot\(\)|\.onSnapshot\(/, "the hook does not race its own calls");
});
