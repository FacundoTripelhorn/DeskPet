import assert from "node:assert/strict";
import test from "node:test";
import {
  categorizeProbeError,
  formatAuthFailure,
  formatFatal,
  formatLaunchLine,
  formatListError,
  formatListSummary,
  formatNotify,
  formatStderrActivity,
  sanitizeSessionSample,
  scrubText,
} from "./probe-session-list-sanitize.mjs";

test("scrubText redacts Windows and POSIX paths and credential-shaped text", () => {
  assert.match(scrubText("cwd=C:\\Users\\Facundo\\DeskPet"), /\[path\]/);
  assert.match(scrubText("open /Users/facundo/project"), /\[path\]/);
  assert.match(scrubText("Authorization: Bearer abc.def.ghi"), /\[REDACTED\]/);
  assert.doesNotMatch(scrubText("cwd=C:\\Users\\Facundo\\DeskPet"), /Facundo|DeskPet/);
});

test("formatLaunchLine never prints the absolute cwd", () => {
  const line = formatLaunchLine({
    note: "windows-wrapper-resolution:2026.09.15-d2fe57e",
    cwdProvided: true,
  });
  assert.equal(line, "launch=windows-wrapper-resolution:2026.09.15-d2fe57e cwd=provided");
  assert.doesNotMatch(line, /\\|\/Users|C:/);
});

test("sanitizeSessionSample hides ids, titles, and absolute paths", () => {
  const probeCwd = "C:\\Users\\Facundo\\DeskPet";
  const sample = sanitizeSessionSample([
    { sessionId: "abcdef12-3456-7890", cwd: probeCwd, title: "Secret plan", updatedAt: "2026-01-01" },
    { sessionId: "zzzzzzzz-1111-2222", cwd: "D:\\Other", title: "" },
  ], probeCwd);
  assert.deepEqual(sample, [
    { sessionId: "present", cwd: "probe-cwd", title: "present", updatedAt: "present" },
    { sessionId: "present", cwd: "other-cwd", title: "empty", updatedAt: "undefined" },
  ]);
  assert.doesNotMatch(JSON.stringify(sample), /abcdef|Secret|Facundo|Other/);
});

test("categorizeProbeError maps auth and unsupported without raw messages", () => {
  assert.deepEqual(
    categorizeProbeError(Object.assign(new Error("Authentication required"), { rpc: { code: -32000 } })),
    { kind: "auth-required", code: -32000 },
  );
  assert.deepEqual(
    categorizeProbeError(Object.assign(new Error("Method not found"), { rpc: { code: -32601 } })),
    { kind: "unsupported", code: -32601 },
  );
  assert.equal(formatAuthFailure(Object.assign(new Error("not logged in at C:\\Users\\x"), { rpc: { code: -32000 } })), "authenticate=failed kind=auth-required code=-32000");
  assert.equal(formatListError("emptyParams", Object.assign(new Error("Authentication required"), { rpc: { code: -32000 } })), "session/list.emptyParams=ERROR kind=auth-required code=-32000");
  assert.equal(formatFatal(new Error("spawn EPERM at C:\\secret")), "FATAL kind=transport code=none");
});

test("formatListSummary reports counts and pagination without raw rows", () => {
  const lines = formatListSummary("emptyParams", {
    sessions: [{ sessionId: "sess-real", cwd: "/tmp/x", title: "Hello" }],
    nextCursor: "page-2",
  });
  assert.deepEqual(lines, [
    "session/list.emptyParams.count=1",
    "session/list.emptyParams.nextCursor=present",
    'session/list.emptyParams.sample=[{"sessionId":"present","cwd":"other-cwd","title":"present","updatedAt":"undefined"}]',
  ]);
});

test("notify and stderr helpers avoid echoing raw agent noise", () => {
  assert.equal(formatNotify("session/update"), "notify session/update");
  assert.equal(formatNotify("cursor/task"), "notify cursor/task");
  assert.equal(formatNotify("weird/internal"), "notify (other)");
  assert.equal(formatStderrActivity(0), null);
  assert.equal(formatStderrActivity(12), "stderr=bytes:12");
  assert.equal(formatStderrActivity(900), "stderr=bytes:400+");
});
