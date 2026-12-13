import assert from "node:assert/strict";
import { test } from "node:test";
import { IdentityUnavailable, errorCode, hasExited, systemRoot, validPid } from "./process-facts.mjs";
import { Identity, Termination } from "./process-identity.mjs";

test("validPid accepts only positive safe integers", () => {
  for (const pid of [1, 4, 40_000]) assert.equal(validPid(pid), true, String(pid));
  for (const pid of [0, -1, 1.5, Number.NaN, "12", null, undefined, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(validPid(pid), false, String(pid));
  }
});

test("errorCode reads a system error's code and nothing else", () => {
  assert.equal(errorCode(Object.assign(new Error("x"), { code: "ESRCH" })), "ESRCH");
  assert.equal(errorCode(new Error("no code")), undefined);
  assert.equal(errorCode("ESRCH"), undefined);
  assert.equal(errorCode(null), undefined);
});

test("hasExited is true only for a zombie or a dead /proc state", () => {
  assert.equal(hasExited(null), false);
  assert.equal(hasExited({ state: "S" }), false);
  assert.equal(hasExited({ state: "Z" }), true);
  assert.equal(hasExited({ state: "X" }), true);
});

test("IdentityUnavailable keeps its message and marks itself", () => {
  const error = new IdentityUnavailable("Process query failed.");
  assert.ok(error instanceof Error);
  assert.equal(error.message, "Process query failed.");
  assert.equal(error.identityUnavailable, true);
});

test("systemRoot falls back to C:\\Windows only when the environment names no folder", () => {
  const saved = { SystemRoot: process.env.SystemRoot, windir: process.env.windir };
  try {
    delete process.env.SystemRoot;
    delete process.env.windir;
    assert.equal(systemRoot(), "C:\\Windows");
    process.env.windir = "D:\\Win";
    assert.equal(systemRoot(), "D:\\Win");
    process.env.SystemRoot = "E:\\Sys";
    assert.equal(systemRoot(), "E:\\Sys");
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("the verdict names keep the values the process ledger compares", () => {
  assert.deepEqual({ ...Identity }, { OURS: "ours", GONE: "gone", UNVERIFIABLE: "unverifiable" });
  assert.deepEqual({ ...Termination }, { GONE: "gone", UNCONFIRMED: "unconfirmed" });
});
