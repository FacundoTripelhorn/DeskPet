import assert from "node:assert/strict";
import test from "node:test";
import {
  assembleShareableProbeLines,
  categorizeProbeError,
  formatAuthFailure,
  formatAuthMethods,
  formatFatal,
  formatLaunchLine,
  formatListError,
  formatListSummary,
  formatNotify,
  formatStderrActivity,
  numericRpcCode,
  sanitizeSessionSample,
  scrubText,
  transportFailure,
} from "./probe-session-list-sanitize.mjs";

const FORBIDDEN = [
  /abcdef12-3456-7890/,
  /Secret plan/,
  /Facundo/,
  /C:\\Users/,
  /\/Users\//,
  /Bearer\s+sk-/,
  /evil-oauth/,
  /session\/leak/,
  /password=hunter2/,
  /code=not-a-number/,
];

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

test("formatAuthMethods reports count and cursor_login without arbitrary ids", () => {
  assert.equal(
    formatAuthMethods([{ id: "cursor_login", name: "Cursor Login" }, { id: "evil-oauth", name: "Leak me" }]),
    "authMethods.count=2 cursor_login=present",
  );
  assert.equal(formatAuthMethods([{ id: "other_method" }]), "authMethods.count=1 cursor_login=absent");
  assert.equal(formatAuthMethods(null), "authMethods.count=0 cursor_login=absent");
  assert.doesNotMatch(formatAuthMethods([{ id: "evil-oauth" }]), /evil-oauth/);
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

test("numericRpcCode accepts only finite integers", () => {
  assert.equal(numericRpcCode(-32000), -32000);
  assert.equal(numericRpcCode(0), 0);
  assert.equal(numericRpcCode(" -32000 "), null);
  assert.equal(numericRpcCode("password=hunter2"), null);
  assert.equal(numericRpcCode({ code: -32000 }), null);
  assert.equal(numericRpcCode(Number.NaN), null);
  assert.equal(numericRpcCode(1.5), null);
  assert.equal(numericRpcCode(undefined), null);
});

test("categorizeProbeError maps auth and unsupported without raw messages or bad codes", () => {
  assert.deepEqual(
    categorizeProbeError(Object.assign(new Error("Authentication required"), { rpc: { code: -32000 } })),
    { kind: "auth-required", code: -32000 },
  );
  assert.deepEqual(
    categorizeProbeError(Object.assign(new Error("Method not found"), { rpc: { code: -32601 } })),
    { kind: "unsupported", code: -32601 },
  );
  assert.deepEqual(
    categorizeProbeError(Object.assign(new Error("Authentication required"), { rpc: { code: "password=hunter2" } })),
    { kind: "auth-required", code: -32000 },
  );
  assert.deepEqual(
    categorizeProbeError(Object.assign(new Error("something else"), { rpc: { code: { nested: true } } })),
    { kind: "rpc-error", code: null },
  );
  assert.equal(formatAuthFailure(Object.assign(new Error("not logged in at C:\\Users\\x"), { rpc: { code: -32000 } })), "authenticate=failed kind=auth-required code=-32000");
  assert.equal(formatListError("emptyParams", Object.assign(new Error("Authentication required"), { rpc: { code: -32000 } })), "session/list.emptyParams=ERROR kind=auth-required code=-32000");
  assert.equal(formatFatal(new Error("spawn EPERM at C:\\secret")), "FATAL kind=transport code=none");
  assert.doesNotMatch(
    formatListError("emptyParams", Object.assign(new Error("boom"), { rpc: { code: "C:\\Users\\secret" } })),
    /C:\\Users|secret/,
  );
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

test("formatNotify uses a strict allowlist and never echoes provider-controlled names", () => {
  assert.equal(formatNotify("session/update"), "notify session/update");
  assert.equal(formatNotify("cursor/task"), "notify cursor/task");
  assert.equal(formatNotify("notifications/message"), "notify notifications/message");
  assert.equal(formatNotify("weird/internal"), "notify (other)");
  assert.equal(formatNotify("session/leak C:\\Users\\Facundo token=Bearer sk-secret"), "notify (other)");
  assert.equal(formatNotify("cursor/exfiltrate password=hunter2"), "notify (other)");
  assert.equal(formatNotify("session/update/extra"), "notify (other)");
  assert.equal(formatStderrActivity(0), null);
  assert.equal(formatStderrActivity(12), "stderr=bytes:12");
  assert.equal(formatStderrActivity(900), "stderr=bytes:400+");
});

test("transportFailure and formatFatal never echo spawn paths or argv", () => {
  const raw = Object.assign(new Error("spawn C:\\Users\\Facundo\\AppData\\Local\\cursor-agent\\node.exe ENOENT"), {
    code: "ENOENT",
    path: "C:\\Users\\Facundo\\AppData\\Local\\cursor-agent\\node.exe",
    spawnargs: ["C:\\Users\\Facundo\\secret\\index.js", "acp"],
    syscall: "spawn",
  });
  const safe = transportFailure(raw);
  assert.equal(safe.transportError, true);
  assert.equal(safe.message, "Cursor ACP launch missing");
  assert.doesNotMatch(safe.message, /Facundo|cursor-agent|index\.js|secret/);
  const line = formatFatal(safe);
  assert.equal(line, "FATAL kind=transport code=none");
  assert.doesNotMatch(line, /Facundo|AppData|cursor-agent|ENOENT|spawnargs/);
  assert.equal(formatFatal(transportFailure(Object.assign(new Error("EACCES"), { code: "EACCES" }))), "FATAL kind=transport code=none");
});

test("assembleShareableProbeLines never contains sensitive provider-controlled strings", () => {
  const lines = assembleShareableProbeLines({
    authMethods: [
      { id: "cursor_login", name: "Cursor Login" },
      { id: "evil-oauth", description: "C:\\Users\\Facundo\\token.json" },
    ],
    authenticated: false,
    authError: Object.assign(new Error("Authentication required at C:\\Users\\Facundo"), {
      rpc: { code: "password=hunter2", message: "Bearer sk-live-secret" },
    }),
    listResult: {
      sessions: [
        {
          sessionId: "abcdef12-3456-7890",
          cwd: "C:\\Users\\Facundo\\DeskPet",
          title: "Secret plan",
          updatedAt: "2026-01-01",
        },
      ],
      nextCursor: "page-with-secret",
    },
    notifyMethods: [
      "session/update",
      "session/leak C:\\Users\\Facundo Bearer sk-secret",
      "cursor/exfiltrate password=hunter2",
    ],
    stderrBytes: 512,
  });
  const transcript = lines.join("\n");
  assert.match(transcript, /authMethods\.count=2 cursor_login=present/);
  assert.match(transcript, /authenticate=failed kind=auth-required/);
  assert.match(transcript, /session\/list\.emptyParams\.count=1/);
  assert.match(transcript, /session\/list\.emptyParams\.nextCursor=present/);
  assert.match(transcript, /notify session\/update/);
  assert.match(transcript, /notify \(other\)/);
  assert.match(transcript, /stderr=bytes:400\+/);
  for (const pattern of FORBIDDEN) {
    assert.doesNotMatch(transcript, pattern, `transcript must not match ${pattern}`);
  }
  assert.doesNotMatch(transcript, /evil-oauth|page-with-secret|sk-live|sk-secret|Secret plan|abcdef12/);
});
