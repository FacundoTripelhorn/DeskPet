import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import {
  normalizeSessionInfo,
  normalizeSessionListResult,
  sessionListAdvertised,
  sessionListParams,
} from "./session-list.mjs";

test("session/list is advertised only when sessionCapabilities.list is present", () => {
  assert.equal(sessionListAdvertised(null), false);
  assert.equal(sessionListAdvertised({}), false);
  assert.equal(sessionListAdvertised({ sessionCapabilities: {} }), false);
  assert.equal(sessionListAdvertised({ sessionCapabilities: { list: {} } }), true);
  assert.equal(sessionListAdvertised({ sessionCapabilities: { list: { meta: {} } } }), true);
});

test("session/list params accept empty, absolute cwd, and opaque cursor", () => {
  assert.deepEqual(sessionListParams(), {});
  assert.deepEqual(sessionListParams({}), {});
  const cwd = resolve("/tmp/project");
  assert.deepEqual(sessionListParams({ cwd }), { cwd });
  assert.deepEqual(sessionListParams({ cursor: "page-2" }), { cursor: "page-2" });
  assert.throws(() => sessionListParams({ cwd: "relative" }), /absolute path/);
  assert.throws(() => sessionListParams({ cursor: 12 }), /cursor must be a string/);
});

test("session info requires sessionId and absolute cwd; optional fields stay optional", () => {
  assert.equal(normalizeSessionInfo(null), null);
  assert.equal(normalizeSessionInfo({ sessionId: "s1" }), null);
  assert.equal(normalizeSessionInfo({ sessionId: "s1", cwd: "rel" }), null);
  const cwd = resolve("/home/user/proj");
  assert.deepEqual(normalizeSessionInfo({ sessionId: "s1", cwd }), { sessionId: "s1", cwd });
  assert.deepEqual(
    normalizeSessionInfo({ sessionId: "s1", cwd, title: "Hello", updatedAt: "2026-01-01T00:00:00Z" }),
    { sessionId: "s1", cwd, title: "Hello", updatedAt: "2026-01-01T00:00:00Z" },
  );
});

test("session/list result keeps valid rows, drops junk, and preserves nextCursor", () => {
  const cwd = resolve("/home/user/proj");
  const normalized = normalizeSessionListResult({
    sessions: [
      { sessionId: "ok", cwd, title: "A" },
      { sessionId: "bad" },
      null,
      { sessionId: "ok2", cwd },
    ],
    nextCursor: "next",
  });
  assert.deepEqual(normalized, {
    sessions: [
      { sessionId: "ok", cwd, title: "A" },
      { sessionId: "ok2", cwd },
    ],
    nextCursor: "next",
  });
  assert.throws(() => normalizeSessionListResult(null), /malformed/);
  assert.throws(() => normalizeSessionListResult({}), /missing sessions/);
  assert.deepEqual(normalizeSessionListResult({ sessions: [] }), { sessions: [] });
});
