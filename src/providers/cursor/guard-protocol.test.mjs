import assert from "node:assert/strict";
import test from "node:test";
import { GuardMessage, KillSignal, SPAWN_FAILED, killSignal, parseGuardCommand, parseGuardReport, transportError } from "./guard-protocol.mjs";

test("a spawned report needs a positive safe-integer PID; rss is kept only when finite", () => {
  assert.deepEqual(parseGuardReport({ t: GuardMessage.SPAWNED, pid: 42, rss: 1024 }), { t: GuardMessage.SPAWNED, pid: 42, rss: 1024 });
  assert.deepEqual(parseGuardReport({ t: GuardMessage.SPAWNED, pid: 42, rss: "big" }), { t: GuardMessage.SPAWNED, pid: 42, rss: null });
  for (const pid of [0, -1, 1.5, "42", Number.MAX_SAFE_INTEGER + 1, undefined]) {
    assert.equal(parseGuardReport({ t: GuardMessage.SPAWNED, pid }), null, String(pid));
  }
});

test("an exit report keeps only a safe-integer code and a string signal", () => {
  assert.deepEqual(parseGuardReport({ t: GuardMessage.EXIT, code: 0, signal: null }), { t: GuardMessage.EXIT, code: 0, signal: null });
  assert.deepEqual(parseGuardReport({ t: GuardMessage.EXIT, code: "1", signal: 9 }), { t: GuardMessage.EXIT, code: null, signal: null });
  assert.deepEqual(parseGuardReport({ t: GuardMessage.EXIT, code: null, signal: KillSignal.KILL }), { t: GuardMessage.EXIT, code: null, signal: KillSignal.KILL });
});

test("a spawn error without a string code reads as a failed spawn", () => {
  assert.deepEqual(parseGuardReport({ t: GuardMessage.SPAWN_ERROR, code: "ENOENT" }), { t: GuardMessage.SPAWN_ERROR, code: "ENOENT" });
  assert.deepEqual(parseGuardReport({ t: GuardMessage.SPAWN_ERROR, code: 2 }), { t: GuardMessage.SPAWN_ERROR, code: SPAWN_FAILED });
});

test("anything else is not a report: commands, unknown types, non-objects", () => {
  for (const message of [null, undefined, "exit", 7, [], {}, { t: "unknown" }, { t: GuardMessage.KILL }, { t: GuardMessage.START, token: "x" }]) {
    assert.equal(parseGuardReport(message), null, JSON.stringify(message));
  }
});

test("commands: start keeps its token for the guard to check, kill is TERM unless KILL is explicit", () => {
  assert.deepEqual(parseGuardCommand({ t: GuardMessage.START, token: "abc" }), { t: GuardMessage.START, token: "abc" });
  assert.deepEqual(parseGuardCommand({ t: GuardMessage.START, token: 5 }), { t: GuardMessage.START, token: 5 });
  assert.deepEqual(parseGuardCommand({ t: GuardMessage.OPEN, extra: true }), { t: GuardMessage.OPEN });
  assert.deepEqual(parseGuardCommand({ t: GuardMessage.KILL, signal: KillSignal.KILL }), { t: GuardMessage.KILL, signal: KillSignal.KILL });
  assert.deepEqual(parseGuardCommand({ t: GuardMessage.KILL, signal: "SIGINT" }), { t: GuardMessage.KILL, signal: KillSignal.TERM });
  for (const message of [null, [], { t: GuardMessage.SPAWNED, pid: 1 }, { t: "reboot" }]) {
    assert.equal(parseGuardCommand(message), null, JSON.stringify(message));
  }
});

test("killSignal and transportError", () => {
  assert.equal(killSignal(KillSignal.KILL), KillSignal.KILL);
  assert.equal(killSignal(undefined), KillSignal.TERM);
  const error = transportError("lost", { code: "EPIPE" });
  assert.equal(error.message, "lost");
  assert.equal(error.transportError, true);
  assert.equal(error.code, "EPIPE");
});
