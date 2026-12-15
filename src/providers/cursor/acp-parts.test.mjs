import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { redact, requestFailure, transportFailure } from "./acp-errors.mjs";
import { createWaiter, dispatchToHandlers, parseRpcLine } from "./acp-request.mjs";
import { abandonChild, boundedWait, stopAbandoned } from "./acp-stop.mjs";

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

test("failures keep their kind and lose their secrets", () => {
  assert.equal(redact("sent Bearer abc.def"), "sent Bearer [REDACTED]");
  const rpc = requestFailure({ code: 1, message: "password=s3cret" });
  assert.equal(rpc.rpcError, true);
  assert.equal(rpc.message, "password=[REDACTED]");
  const transport = requestFailure(transportFailure(new Error("pipe closed")));
  assert.equal(transport.transportError, true);
  assert.equal(transport.rpcError, undefined);
  assert.equal(requestFailure(new Error("plain")).transportError, undefined);
});

function spec(overrides = {}) {
  return { method: "m", timeoutMs: 20, idle: false, isPending: () => true, forget() {}, onTimeout() {}, ...overrides };
}

test("a normal request forgets itself, fails as transport and then stops the child on timeout", async () => {
  const order = [];
  let failure;
  createWaiter(spec({ forget: () => order.push("forget"), onTimeout: () => order.push("stop") }), () => {}, (error) => {
    order.push("reject");
    failure = error;
  });
  await sleep(50);
  assert.deepEqual(order, ["forget", "reject", "stop"]);
  assert.equal(failure.transportError, true);
});

test("an idle request reports a stall once, keeps waiting, and re-arms on activity", async () => {
  let stalls = 0;
  let result;
  const waiter = createWaiter(spec({ idle: true, onIdle: () => { stalls += 1; } }), (value) => { result = value; }, () => assert.fail("rejected"));
  await sleep(60);
  assert.equal(stalls, 1);
  assert.equal(waiter.noteActivity(), true);
  assert.equal(waiter.noteActivity(), false);
  waiter.resolve("done");
  assert.equal(result, "done");
  assert.equal(waiter.noteActivity(), false);
});

test("an aborted request fails with the write's own error and its timer stops", async () => {
  let failure;
  const raw = new Error("write failed");
  const waiter = createWaiter(spec({ forget: () => assert.fail("timed out") }), () => {}, (error) => { failure = error; });
  waiter.abort(raw);
  await sleep(40);
  assert.equal(failure, raw);
});

test("only JSON objects are routed, and a throwing handler answers the request with an error", () => {
  assert.equal(parseRpcLine("  "), null);
  assert.equal(parseRpcLine("not json"), null);
  assert.equal(parseRpcLine("null"), null);
  assert.deepEqual(parseRpcLine('{"id":1}'), { id: 1 });
  const answered = [];
  const seen = [];
  const handlers = [() => { throw new Error("boom"); }, (message) => seen.push(message.method)];
  dispatchToHandlers(handlers, { id: 7, method: "ask" }, (id) => answered.push(id));
  dispatchToHandlers(handlers, { method: "note" }, (id) => answered.push(id));
  assert.deepEqual(answered, [7]);
  assert.deepEqual(seen, ["ask", "note"]);
});

function fakeChild({ exitsOnKill }) {
  const child = new EventEmitter();
  Object.assign(child, { pid: 1, exitCode: null, signalCode: null, kills: 0 });
  child.kill = () => {
    child.kills += 1;
    if (exitsOnKill) child.emit("exit", null, "SIGKILL");
  };
  return child;
}

test("a dropped child stays abandoned until its exit is seen", async () => {
  const abandoned = new Set();
  abandonChild(abandoned, fakeChild({ exitsOnKill: true }));
  assert.equal(abandoned.size, 0);
  const stubborn = fakeChild({ exitsOnKill: false });
  abandonChild(abandoned, stubborn);
  assert.equal(abandoned.size, 1);
  await stopAbandoned(abandoned, 20);
  assert.equal(stubborn.kills, 2);
  stubborn.emit("exit", 0, null);
  assert.equal(abandoned.size, 0);
});

test("a bounded wait ends at its limit", async () => {
  const started = Date.now();
  await boundedWait(new Promise(() => {}), 20);
  assert.ok(Date.now() - started < 1_000);
});
