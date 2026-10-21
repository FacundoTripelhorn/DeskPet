import assert from "node:assert/strict";
import test from "node:test";
import { LOGIN_COMMAND, connectionNotice, panelStatus, sendOutcome, visibleError } from "./connection.mjs";
import { composerState } from "./composer.mjs";

const OPEN = { deskpetSessionId: "d1", providerSessionId: "s1", cwd: "/x", active: true };

function snapshot(overrides = {}) {
  return {
    sessions: [],
    setup: null,
    phase: "idle",
    queued: 0,
    activity: null,
    error: null,
    errorKind: null,
    messages: [],
    viewing: null,
    cli: { available: true, detail: "Cursor CLI ready." },
    auth: { checked: false, authenticated: false, method: null, reasonCode: null, reason: null },
    ...overrides,
  };
}

const auth = (reasonCode, reason = "x") => ({ checked: true, authenticated: false, method: null, reasonCode, reason });

test("nothing is diagnosed before a check or a first message has run", () => {
  assert.equal(connectionNotice(snapshot()), null);
  assert.equal(connectionNotice(snapshot({ cli: { available: false, detail: "missing" } })), null);
  assert.equal(connectionNotice(null), null);
});

test("a missing CLI offers the install guide and Check again, and nothing invented", () => {
  const notice = connectionNotice(snapshot({
    cli: { available: false, detail: "Cursor CLI (agent) was not found on PATH." },
    auth: auth("cli-missing"),
  }));
  assert.equal(notice.kind, "cli-missing");
  assert.deepEqual(notice.actions, ["install-guide", "check"]);
  assert.match(notice.body, /Install it/);
});

test("both login failures offer the real command and the credential reassurance", () => {
  for (const reasonCode of ["terminal-login-required", "not-authenticated"]) {
    const notice = connectionNotice(snapshot({ auth: auth(reasonCode) }));
    assert.equal(notice.kind, "login-required");
    assert.deepEqual(notice.actions, ["copy-login", "check"]);
    assert.equal(LOGIN_COMMAND, "agent login");
    assert.ok(notice.body.includes("agent login"));
    assert.match(notice.reassurance, /Your Cursor login stays with Cursor/);
  }
});

test("a connection failure is not described as a sign-in problem", () => {
  const notice = connectionNotice(snapshot({ auth: auth("connection-failed", "Cursor exited before it was ready.") }));
  assert.equal(notice.kind, "connection-failed");
  assert.deepEqual(notice.actions, ["check"]);
  assert.equal("detail" in notice, false, "the notice prints only its own wording");
  assert.doesNotMatch(`${notice.title} ${notice.body}`, /sign in|login|log in/i);
});

test("the notice steps aside for a starting conversation, an open session or a saved chat", () => {
  const failing = { auth: auth("not-authenticated") };
  assert.equal(connectionNotice(snapshot({ ...failing, setup: "connecting" })), null);
  assert.equal(connectionNotice(snapshot({ ...failing, sessions: [OPEN] })), null);
  assert.equal(connectionNotice(snapshot({ ...failing, viewing: { id: "c1" } })), null);
});

test("a successful check removes the notice", () => {
  const ok = { checked: true, authenticated: true, method: "cursor_login", reasonCode: null, reason: null };
  assert.equal(connectionNotice(snapshot({ auth: ok })), null);
});

test("the notice never shows the raw error text or the CLI detail", () => {
  const notice = connectionNotice(snapshot({
    error: "raw error with C:\\Users\\private-name",
    cli: { available: false, detail: "detail with C:\\Users\\private-name" },
    auth: auth("cli-missing", "reason with C:\\Users\\private-name"),
  }));
  assert.ok(!JSON.stringify(notice).includes("private-name"));
});

test("the header status is truthful in every state", () => {
  assert.deepEqual(panelStatus(snapshot()), { text: "Listening", tone: "idle" });
  assert.deepEqual(panelStatus(snapshot({ messages: [{ role: "user", status: "complete", content: "a" }], sessions: [OPEN] })), { text: "Ready", tone: "idle" });
  assert.deepEqual(panelStatus(snapshot(), { checking: true }), { text: "Checking Cursor…", tone: "setup" });
  assert.deepEqual(panelStatus(snapshot({ setup: "connecting" })), { text: "Connecting to Cursor…", tone: "setup" });
  assert.deepEqual(panelStatus(snapshot({ setup: "starting" })), { text: "Starting conversation…", tone: "setup" });
  assert.deepEqual(panelStatus(snapshot({ auth: auth("not-authenticated") })), { text: "Authentication required", tone: "attention" });
  assert.deepEqual(panelStatus(snapshot({ auth: auth("connection-failed") })), { text: "Connection failed", tone: "attention" });
  assert.deepEqual(panelStatus(snapshot({ auth: auth("cli-missing"), cli: { available: false, detail: "x" } })), { text: "Cursor not found", tone: "attention" });
  assert.equal(panelStatus(snapshot({ phase: "disconnected", sessions: [OPEN] })).text, "Disconnected");
  assert.equal(panelStatus(snapshot({ phase: "working", sessions: [OPEN] })).text, "Thinking…");
  assert.equal(panelStatus(snapshot({ phase: "working", sessions: [OPEN], activity: "Reading a file" })).text, "Working");
});

test("an open session is never labelled with a stale setup problem", () => {
  const status = panelStatus(snapshot({ sessions: [OPEN], messages: [{ role: "user", status: "complete", content: "a" }], auth: auth("not-authenticated") }));
  assert.equal(status.text, "Ready");
});

test("no status claims success or a permission guarantee", () => {
  const labels = [
    panelStatus(snapshot()), panelStatus(snapshot({ auth: auth("connection-failed") })),
    panelStatus(snapshot({ setup: "connecting" })), panelStatus(snapshot({ phase: "disconnected" })),
  ].map((status) => status.text.toLowerCase());
  for (const label of labels) assert.doesNotMatch(label, /(?<!dis)connected\b|always|asks permission|approved/);
});

test("a message Cursor never accepted goes back into the box with a clear reason", () => {
  assert.deepEqual(sendOutcome({ ok: false, error: "Cursor CLI is not logged in.", unsent: true }), { restore: true, error: "Cursor CLI is not logged in." });
  assert.equal(sendOutcome({ ok: false, unsent: true }).restore, true);
  assert.match(sendOutcome({ ok: false, unsent: true }).error, /not sent/);
});

test("an accepted message is never restored, whether the turn succeeds or fails", () => {
  assert.deepEqual(sendOutcome({ ok: true }), { restore: false, error: null });
  const failedTurn = sendOutcome({ ok: false, error: "The turn failed.", unsent: false });
  assert.equal(failedTurn.restore, false);
  assert.equal(failedTurn.error, "The turn failed.");
});

test("a broken IPC call restores the draft and admits it cannot confirm delivery", () => {
  for (const outcome of [sendOutcome(undefined, { threw: true }), sendOutcome(undefined), sendOutcome(null)]) {
    assert.equal(outcome.restore, true);
    assert.match(outcome.error, /couldn't confirm/);
    assert.match(outcome.error, /before sending it again/);
  }
});

test("the notice and the error row do not say the same thing twice, but other errors still show", () => {
  const status = snapshot({ auth: auth("not-authenticated"), error: "Cursor CLI is not logged in.", errorKind: "status" });
  const notice = connectionNotice(status);
  assert.equal(visibleError(status, "Cursor CLI is not logged in.", notice), null);
  assert.equal(visibleError(status, null, notice), null);
  assert.equal(visibleError(status, "Could not rename that conversation.", notice), "Could not rename that conversation.");
  const run = snapshot({ error: "The turn failed.", errorKind: "run" });
  assert.equal(visibleError(run, null, null), "The turn failed.");
  assert.equal(visibleError(snapshot(), null, null), null);
});

test("no diagnostic state disables the composer", () => {
  for (const state of [
    snapshot({ auth: auth("cli-missing"), cli: { available: false, detail: "x" }, error: "x", errorKind: "status" }),
    snapshot({ auth: auth("not-authenticated"), error: "x", errorKind: "status" }),
    snapshot({ auth: auth("connection-failed"), error: "x", errorKind: "status" }),
  ]) {
    assert.ok(connectionNotice(state));
    assert.equal(composerState(state, "still typing").canSend, true);
  }
});
