import assert from "node:assert/strict";
import test from "node:test";
import { composerState } from "./composer.mjs";
import {
  canRemove,
  contextText,
  displayed,
  historyBadge,
  historyEmptyText,
  leaveOptions,
  messageNote,
  relativeTime,
  viewingHeaderStatus,
  visibleMessages,
} from "./history.mjs";

const NOW = Date.UTC(2026, 9, 16, 12, 0, 0);

function snapshot(overrides = {}) {
  return {
    sessions: [],
    setup: null,
    phase: "idle",
    queued: 0,
    messages: [],
    context: { kind: "general", label: "General chat" },
    conversation: { id: "active-id", title: null, status: null, live: false, saved: false },
    viewing: null,
    selectedConversationId: null,
    history: { loaded: true, items: [] },
    ...overrides,
  };
}

const saved = {
  id: "saved-id",
  title: "Plan the week",
  context: { kind: "project", label: "site" },
  createdAt: NOW - 3_600_000,
  updatedAt: NOW - 3_600_000,
  status: "interrupted",
  readOnly: true,
  note: "This conversation is saved locally. Reconnecting to its Cursor session isn't available yet.",
  messages: [
    { id: "u1", role: "user", createdAt: 1, content: "Long job", status: "complete" },
    { id: "a1", role: "assistant", createdAt: 2, content: "", status: "interrupted" },
    { id: "u2", role: "user", createdAt: 3, content: "Then this", status: "unsent" },
  ],
};

test("last-updated times read naturally and never depend on a locale", () => {
  assert.equal(relativeTime(NOW - 10_000, NOW), "Just now");
  assert.equal(relativeTime(NOW - 5 * 60_000, NOW), "5 min ago");
  assert.equal(relativeTime(NOW - 3 * 3_600_000, NOW), "3 h ago");
  assert.equal(relativeTime(NOW - 30 * 3_600_000, NOW), "Yesterday");
  assert.equal(relativeTime(NOW - 4 * 86_400_000, NOW), "4 days ago");
  assert.match(relativeTime(NOW - 40 * 86_400_000, NOW), /^[A-Z][a-z]{2} \d{1,2}$/);
  assert.match(relativeTime(NOW - 400 * 86_400_000, NOW), /^[A-Z][a-z]{2} \d{1,2}, 2025$/);
  assert.equal(relativeTime(0, NOW), "");
});

test("only the live current conversation is marked active", () => {
  assert.deepEqual(historyBadge({ live: true, current: true, status: "active" }), { text: "Active", tone: "live" });
  assert.deepEqual(historyBadge({ live: false, current: true, status: "ended" }), { text: "Current", tone: "current" });
  assert.deepEqual(historyBadge({ live: false, current: false, status: "interrupted" }), { text: "Interrupted", tone: "interrupted" });
  assert.equal(historyBadge({ live: false, current: false, status: "ended" }), null);
  assert.equal(historyBadge({ live: false, current: false, status: "active" }), null, "a restarted record is never shown as connected");
  assert.equal(canRemove({ current: true }), false);
  assert.equal(canRemove({ current: false }), true);
});

test("the empty state explains when History fills up", () => {
  assert.match(historyEmptyText({ loaded: true, items: [] }), /No saved conversations yet/);
  assert.match(historyEmptyText({ loaded: false, items: [] }), /Loading/);
  assert.equal(contextText({ kind: "general", label: "General chat" }), "General chat");
  assert.equal(contextText({ kind: "project", label: "site" }), "Project: site");
});

test("a saved conversation is displayed read-only with its own messages and context", () => {
  const active = [{ id: "x", role: "user", createdAt: 1, content: "Active message", status: "complete" }];
  const view = displayed(snapshot({ viewing: saved, messages: active }));
  assert.equal(view.readOnly, true);
  assert.equal(view.title, "Plan the week");
  assert.deepEqual(view.context, { kind: "project", label: "site" });
  assert.match(view.note, /saved locally|isn't available|Saved on this computer/i);
  assert.deepEqual(view.messages.map((message) => message.id), ["u1", "a1", "u2"]);
  const back = displayed(snapshot({ messages: active }));
  assert.equal(back.readOnly, false);
  assert.deepEqual(back.messages.map((message) => message.content), ["Active message"]);
});

test("resume waiting uses Connecting / Restoring in the header, not Saved + Resuming", () => {
  const viewing = {
    id: "saved-id",
    title: "Plan",
    context: { kind: "general", label: "General chat" },
    resume: { available: true, state: "resuming", reason: null, note: "Restoring…" },
  };
  assert.deepEqual(viewingHeaderStatus(snapshot({ viewing, setup: "connecting" }), viewing), {
    text: "Connecting to Cursor…",
    tone: "setup",
  });
  assert.deepEqual(viewingHeaderStatus(snapshot({ viewing, setup: "starting" }), viewing), {
    text: "Restoring session…",
    tone: "setup",
  });
  assert.deepEqual(viewingHeaderStatus(snapshot({ viewing: { ...viewing, resume: { ...viewing.resume, state: "failed" } } })), {
    text: "Couldn't restore",
    tone: "attention",
  });
  assert.deepEqual(viewingHeaderStatus(snapshot({ viewing: { ...viewing, resume: { available: true, state: "idle", reason: null, note: "" } } })), {
    text: "Saved conversation",
    tone: "saved",
  });
});

test("interrupted and unsent messages are labelled and kept visible", () => {
  assert.equal(messageNote({ status: "queued" }), "Queued");
  assert.equal(messageNote({ status: "unsent" }), "Not sent");
  assert.match(messageNote({ status: "interrupted" }), /Interrupted/);
  assert.equal(messageNote({ status: "complete" }), null);
  const shown = visibleMessages([
    { role: "assistant", content: "", status: "streaming" },
    { role: "assistant", content: "", status: "interrupted" },
    { role: "assistant", content: "", status: "cancelled" },
    { role: "assistant", content: "", status: "error" },
    { role: "assistant", content: "", status: "complete" },
  ]);
  // Empty in-flight and failed replies remain visible, including saved History.
  assert.deepEqual(shown.map((message) => message.status), ["streaming", "interrupted", "cancelled", "error"]);
  assert.equal(messageNote({ status: "cancelled" }), "Stopped");
  assert.equal(messageNote({ status: "error" }), "The reply did not finish");
});

test("the read-only view cannot send and always offers a way to a new chat", () => {
  const viewingOnly = snapshot({ viewing: { ...saved, resume: { available: true, state: "idle", reason: null, note: saved.note } } });
  const state = composerState(viewingOnly, "Continue please");
  assert.equal(state.viewing, true);
  assert.equal(state.canSend, false);
  assert.deepEqual(leaveOptions(viewingOnly), { back: false, newNeedsConfirm: false, canStartNew: true, busyReason: null });

  const open = { deskpetSessionId: "d", providerSessionId: "sess-1", cwd: "/x", active: true };
  const busy = snapshot({ viewing: saved, sessions: [open], phase: "working", messages: [{ id: "m", role: "user", content: "hi", status: "complete" }] });
  const leave = leaveOptions(busy);
  assert.equal(leave.back, true);
  assert.equal(leave.newNeedsConfirm, true);
  assert.equal(leave.canStartNew, false);
  assert.match(leave.busyReason, /Wait for the reply/);
  assert.equal(leaveOptions(snapshot({ viewing: saved, setup: "connecting" })).canStartNew, false);
  assert.equal(leaveOptions(snapshot({ viewing: saved, sessions: [open], queued: 1 })).canStartNew, false);
});
