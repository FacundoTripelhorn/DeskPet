import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  activeNow,
  armEndSession,
  capacityText,
  endSessionStillValid,
  endSessionText,
  liveStatus,
  multiSession,
  needsYouElsewhere,
} from "./active-now.mjs";
import { contextChangeNeedsConfirmation, contextSwitchNotice, restoreDraft } from "./composer.mjs";
import { createDraftStore } from "./drafts.mjs";
import { canRemove, leaveOptions } from "./history.mjs";

/* Active now, capacity, focus-first End session and per-conversation drafts, with two live sessions. */

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const SESSION_A = "00000000-0000-4000-8000-0000000000aa";

const row = (id, overrides = {}) => ({
  conversationId: id,
  title: id === A ? "Refactor tests" : "Migrate handlers",
  context: { kind: "project", label: id === A ? "deskpet" : "api-service" },
  status: "working",
  focused: false,
  unread: 0,
  queued: 0,
  since: 1,
  ...overrides,
});

function snapshot(overrides = {}) {
  return {
    capacity: { used: 2, limit: 2 },
    live: [row(A, { focused: true }), row(B)],
    conversation: { id: A, title: "Refactor tests" },
    context: { kind: "project", label: "deskpet" },
    viewing: null,
    phase: "working",
    setup: null,
    sessions: [{ deskpetSessionId: SESSION_A, active: true }],
    activeSessionId: SESSION_A,
    messages: [{ id: "m" }],
    queued: 0,
    needsYou: { count: 0 },
    ...overrides,
  };
}

test("Active now appears once something runs in the background, with every live row and the capacity", () => {
  const view = activeNow(snapshot());
  assert.equal(view.visible, true);
  assert.deepEqual(view.rows.map((item) => [item.conversationId, item.shown, item.label.text, item.canEnd]), [
    [A, true, "Working", true],
    [B, false, "Working", true],
  ]);
  assert.deepEqual(view.capacity, { text: "2/2 running", label: "2 of 2 Cursor sessions running", full: true });

  // Only the shown conversation is live: History already marks it Active, so no group.
  assert.equal(activeNow(snapshot({ live: [row(A, { focused: true })], capacity: { used: 1, limit: 2 } })).visible, false);
  // A draft on screen with one conversation running behind it: 1/2.
  const behind = activeNow(snapshot({ live: [row(A)], capacity: { used: 1, limit: 2 }, conversation: { id: B, title: null } }));
  assert.equal(behind.visible, true);
  assert.equal(behind.capacity.text, "1/2 running");
  assert.equal(behind.capacity.full, false);
  assert.equal(behind.rows[0].shown, false);
  // The single-session compatibility mode never shows the group.
  assert.equal(activeNow(snapshot({ capacity: { used: 1, limit: 1 } })).visible, false);
  assert.equal(activeNow({}).visible, false);
});

test("a saved conversation on screen marks no live row as shown", () => {
  const view = activeNow(snapshot({ viewing: { id: "saved" } }));
  assert.equal(view.rows.some((item) => item.shown), false);
});

test("live statuses are truthful words with existing status tones; only rows with a session can be ended", () => {
  const expected = {
    starting: ["Starting", "setup", false],
    restoring: ["Restoring", "setup", false],
    working: ["Working", "working", true],
    "needs-you": ["Needs you", "needs", true],
    completed: ["Completed", "ready", true],
    ready: ["Ready", "ready", true],
    failed: ["Failed", "error", true],
    // A first start that failed after focus moved on: no session to end; opening it retries.
    "start-failed": ["Couldn't start", "error", false],
    disconnected: ["Disconnected", "disconnected", false],
    ending: ["Ending", "saved", false],
  };
  for (const [status, [text, tone, canEnd]] of Object.entries(expected)) {
    assert.deepEqual(liveStatus(status), { text, tone }, status);
    const view = activeNow(snapshot({ live: [row(A, { focused: true }), row(B, { status })] }));
    assert.equal(view.rows[1].canEnd, canEnd, status);
  }
  assert.deepEqual(liveStatus("something-new"), { text: "Active", tone: "ready" });
  // Every tone is one the header already styles (styles.css), so no colour is invented.
  const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
  for (const { tone } of Object.values(expected).map(([, t]) => ({ tone: t }))) {
    if (tone === "ready") continue; // the default dot colour
    assert.match(css, new RegExp(`\\.header-status-${tone} \\.header-status-dot`), tone);
  }
});

test("capacity text is bounded and readable", () => {
  assert.deepEqual(capacityText({ used: 0, limit: 2 }), { text: "0/2 running", label: "0 of 2 Cursor sessions running", full: false });
  assert.equal(capacityText(undefined).text, "0/1 running");
});

test("Needs you elsewhere points at the waiting background conversation, or the focused one from a saved view", () => {
  assert.equal(needsYouElsewhere(snapshot()), null);
  // The focused conversation waiting is shown by its own card, not a strip.
  assert.equal(needsYouElsewhere(snapshot({ live: [row(A, { focused: true, status: "needs-you" }), row(B)] })), null);
  assert.deepEqual(needsYouElsewhere(snapshot({ live: [row(A, { focused: true }), row(B, { status: "needs-you" })] })), {
    conversationId: B, focused: false, label: "api-service", title: "Migrate handlers",
  });
  // A saved conversation on screen: the focused conversation's request is "elsewhere" too.
  const saved = needsYouElsewhere(snapshot({ viewing: { id: "saved" }, live: [row(A, { focused: true, status: "needs-you" })] }));
  assert.equal(saved.focused, true);
  assert.equal(saved.conversationId, A);
  // Single-session snapshots keep the old strip from the count alone.
  assert.deepEqual(needsYouElsewhere({ viewing: { id: "saved" }, live: [], needsYou: { count: 1 } }), {
    conversationId: null, focused: true, label: "", title: "",
  });
});

test("End session arms only on the snapshot that shows that conversation with a live session", () => {
  assert.equal(armEndSession(B, snapshot()), null, "B is not on screen yet");
  assert.equal(armEndSession(A, snapshot({ viewing: { id: "saved" } })), null);
  assert.equal(armEndSession(A, snapshot({ activeSessionId: null })), null, "still starting: nothing to end");
  assert.equal(armEndSession(null, snapshot()), null);
  assert.deepEqual(armEndSession(A, snapshot()), { conversationId: A, sessionId: SESSION_A, stopRunning: true });
  assert.deepEqual(armEndSession(A, snapshot({ phase: "completed" })), { conversationId: A, sessionId: SESSION_A, stopRunning: false });
});

test("an armed confirmation closes when the conversation, its runtime or its running state changes", () => {
  const idle = armEndSession(A, snapshot({ phase: "idle" }));
  assert.equal(endSessionStillValid(idle, snapshot({ phase: "idle" })), true);
  assert.equal(endSessionStillValid(idle, snapshot({ phase: "working" })), false, "a reply started after it was confirmed");
  assert.equal(endSessionStillValid(idle, snapshot({ phase: "idle", conversation: { id: B } })), false);
  assert.equal(endSessionStillValid(idle, snapshot({ phase: "idle", activeSessionId: "00000000-0000-4000-8000-0000000000ff" })), false);
  assert.equal(endSessionStillValid(idle, snapshot({ phase: "idle", viewing: { id: "saved" } })), false);
  assert.equal(endSessionStillValid(null, snapshot()), false);
});

test("the confirmation names the conversation, its folder and whether a reply stops", () => {
  const running = armEndSession(A, snapshot());
  assert.equal(endSessionText(running, snapshot()), "Refactor tests · deskpet is working. Stop the reply and end this Cursor session? Local History is kept.");
  const idle = armEndSession(A, snapshot({ phase: "idle" }));
  assert.equal(endSessionText(idle, snapshot({ phase: "idle", context: { kind: "general", label: "General chat" } })),
    "End the Cursor session for Refactor tests · General? Local History is kept.");
});

test("drafts stay with their own conversation across A → B → A and saved views", () => {
  const drafts = createDraftStore();
  assert.equal(drafts.switchTo(A, ""), "");
  // Typed in A, switch to B: B starts empty, A's text is kept.
  assert.equal(drafts.switchTo(B, "half a thought for A"), "");
  assert.equal(drafts.peek(A), "half a thought for A");
  // Typed in B, back to A: A's text returns and B's is kept.
  assert.equal(drafts.switchTo(A, "B's question"), "half a thought for A");
  assert.equal(drafts.peek(B), "B's question");
  assert.equal(drafts.peek(A), "", "the shown conversation's text lives in the composer, not the store");
  // Showing the same conversation again changes nothing.
  assert.equal(drafts.switchTo(A, "edited"), "edited");
  // An emptied draft is forgotten.
  drafts.switchTo(B, "");
  assert.equal(drafts.peek(A), "");
  assert.equal(drafts.owner, B);
});

test("a message that never reached Cursor goes back to its own conversation's draft", () => {
  const drafts = createDraftStore();
  drafts.switchTo(A, "");
  drafts.switchTo(B, "");
  drafts.restore(A, "Task for A", restoreDraft);
  assert.equal(drafts.peek(A), "Task for A");
  assert.equal(drafts.peek(B), "");
  drafts.restore(A, "first", restoreDraft);
  assert.equal(drafts.peek(A), "first\nTask for A", "kept text stays after the restored message");
  assert.equal(drafts.switchTo(A, "typed in B"), "first\nTask for A");
});

test("with several live sessions, leaving or switching context interrupts nothing and asks nothing", () => {
  const multi = snapshot();
  assert.equal(multiSession(multi), true);
  assert.deepEqual(leaveOptions(multi), { back: true, newNeedsConfirm: false, canStartNew: true, busyReason: null });
  assert.equal(contextChangeNeedsConfirmation(multi), false);
  assert.equal(contextSwitchNotice(multi), null);
  assert.equal(contextSwitchNotice({ ...multi, queued: 2 }), null);
  assert.equal(contextSwitchNotice({ ...multi, setup: "connecting" }), null);
  assert.equal(contextSwitchNotice(multi, true).title, "Please wait", "another navigation still blocks");

  // The single-session mode keeps every existing rule.
  const single = { ...multi, capacity: { used: 1, limit: 1 } };
  assert.equal(multiSession(single), false);
  assert.equal(leaveOptions(single).newNeedsConfirm, true);
  assert.equal(leaveOptions(single).canStartNew, false);
  assert.equal(contextChangeNeedsConfirmation(single), true);
  assert.equal(contextSwitchNotice(single).title, "Can't switch projects during a reply");
});

test("a live conversation cannot be removed from History, like the one on screen", () => {
  assert.equal(canRemove({ current: false, live: false }), true);
  assert.equal(canRemove({ current: true, live: false }), false);
  assert.equal(canRemove({ current: false, live: true }), false);
});

test("the panel wires Active now, drafts and End session through the narrow bridge only", () => {
  const read = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
  const panel = read("./panel-main.tsx");
  const history = read("./HistoryPanel.tsx") + read("./ActiveNow.tsx");
  const end = read("./EndSession.tsx");
  const draftHook = read("./use-conversation-draft.ts");
  // Opening a live row is select-conversation (presentation only); End session asks first.
  assert.match(panel, /api\?\.selectConversation\(row\.conversationId\)/);
  assert.match(end, /api\?\.endSession\(confirm\)/);
  assert.equal((panel + end).match(/api\?\.endSession\(/g).length, 1, "one call site, behind the confirmation");
  // Drafts never leave the window: only the existing boolean is reported.
  assert.doesNotMatch(panel, /setDraftPresent\(text/);
  assert.match(panel, /useConversationDraft\(snapshot\?\.conversation\.id \?\? null\)/);
  assert.match(draftHook, /store\.current\.switchTo\(focusedId, textRef\.current\)/);
  assert.doesNotMatch(draftHook, /api|ipc|deskpet/i);
  // End session is never next to Stop: it is not in the composer toolbar.
  const toolbar = panel.slice(panel.indexOf('<div className="composer-actions">'), panel.indexOf("</form>"));
  assert.doesNotMatch(toolbar.slice(0, toolbar.indexOf("</div>")), /endSession|End session/);
  // History offers no Stop for a background row; its only session action is the focus-first End.
  assert.doesNotMatch(history, /cancel\(|Stop/);
  assert.match(history, /onEndSession\(row\)/);
});
