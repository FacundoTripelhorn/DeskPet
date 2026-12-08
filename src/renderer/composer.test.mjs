import assert from "node:assert/strict";
import test from "node:test";
import { composerState, contextChangeNeedsConfirmation, contextSwitchNotice, draftHoldsPanel, resizeComposer, restoreDraft, shouldSendOnKey } from "./composer.mjs";

function snapshot(overrides = {}) {
  return { sessions: [], setup: null, phase: "idle", queued: 0, ...overrides };
}

const open = { deskpetSessionId: "d1", providerSessionId: "sess-1", cwd: "/x", active: true };

test("a fresh conversation can send right away", () => {
  const state = composerState(snapshot(), "Hello Dinosaurio");
  assert.equal(state.canSend, true);
  assert.equal(state.sendLabel, "Send");
  assert.equal(state.started, false);
  assert.equal(composerState(snapshot(), "   ").canSend, false);
});

test("only session setup blocks the composer", () => {
  for (const setup of ["connecting", "starting"]) {
    const state = composerState(snapshot({ setup }), "second");
    assert.equal(state.settingUp, true);
    assert.equal(state.canSend, false);
    assert.equal(state.canStartNew, false);
  }
});

test("a follow-up during the first turn can be queued once the session exists", () => {
  const firstTurn = snapshot({ sessions: [open], phase: "working" });
  const state = composerState(firstTurn, "Follow-up");
  assert.equal(state.settingUp, false);
  assert.equal(state.canSend, true);
  assert.equal(state.sendLabel, "Queue");
  assert.equal(state.canStartNew, false);
  assert.equal(composerState(snapshot({ sessions: [open], phase: "stalled" }), "x").sendLabel, "Queue");
  const idle = composerState(snapshot({ sessions: [open], phase: "completed" }), "Next");
  assert.equal(idle.canSend, true);
  assert.equal(idle.sendLabel, "Send");
  assert.equal(idle.canStartNew, true);
});

test("an ended conversation cannot send and offers a new conversation", () => {
  const state = composerState(snapshot({ sessions: [{ ...open, active: false }], phase: "disconnected" }), "Hi");
  assert.equal(state.ended, true);
  assert.equal(state.canSend, false);
  assert.equal(state.canStartNew, true);
});

test("a failed setup puts the draft back without dropping newer text", () => {
  assert.equal(restoreDraft("", "Hello Dinosaurio"), "Hello Dinosaurio");
  assert.equal(restoreDraft("  ", "Hello Dinosaurio"), "Hello Dinosaurio");
  assert.equal(restoreDraft("typed later", "Hello Dinosaurio"), "Hello Dinosaurio\ntyped later");
});

test("stacked composer grows without moving the toolbar, caps at 128 DIP, and shrinks again", () => {
  let height = 38;
  const textarea = { style: {}, get scrollHeight() { return height; } };
  resizeComposer(textarea);
  assert.equal(textarea.style.height, "56px");
  height = 82;
  resizeComposer(textarea);
  assert.equal(textarea.style.height, "82px");
  height = 500;
  resizeComposer(textarea);
  assert.equal(textarea.style.height, "128px");
  height = 28;
  resizeComposer(textarea);
  assert.equal(textarea.style.height, "56px");
  assert.doesNotThrow(() => resizeComposer(null));
});

test("the Quick Bubble's box uses the same rule with its own bounds", () => {
  let height = 10;
  const textarea = { style: {}, get scrollHeight() { return height; } };
  resizeComposer(textarea, { min: 22, max: 66 });
  assert.equal(textarea.style.height, "22px");
  height = 200;
  resizeComposer(textarea, { min: 22, max: 66 });
  assert.equal(textarea.style.height, "66px");
});

test("Enter sends, Shift+Enter adds a newline, and IME composition never sends", () => {
  const key = (overrides = {}) => ({ key: "Enter", shiftKey: false, altKey: false, isComposing: false,
    nativeEvent: { isComposing: false, keyCode: 13 }, keyCode: 13, ...overrides });
  assert.equal(shouldSendOnKey(key()), true);
  assert.equal(shouldSendOnKey(key({ shiftKey: true })), false);
  assert.equal(shouldSendOnKey(key({ altKey: true })), false);
  assert.equal(shouldSendOnKey(key({ isComposing: true })), false);
  assert.equal(shouldSendOnKey(key({ nativeEvent: { isComposing: true } })), false);
  assert.equal(shouldSendOnKey(key({ keyCode: 229 })), false);
  assert.equal(shouldSendOnKey(key({ nativeEvent: { keyCode: 229 } })), false);
  assert.equal(shouldSendOnKey(key({ key: "a" })), false);
  assert.equal(shouldSendOnKey(null), false);
});

test("changing the context of a started conversation requires confirmation", () => {
  assert.equal(contextChangeNeedsConfirmation(snapshot()), false);
  assert.equal(contextChangeNeedsConfirmation(snapshot({ sessions: [open] })), true);
  assert.equal(contextChangeNeedsConfirmation(snapshot({ setup: "starting" })), true);
});

test("project picker explains blocking states and becomes available after work completes", () => {
  assert.equal(contextSwitchNotice(snapshot()), null);
  assert.match(contextSwitchNotice(snapshot({ phase: "working" })).title, /Can't switch projects/);
  assert.match(contextSwitchNotice(snapshot({ phase: "stalled" })).detail, /Stop/);
  assert.match(contextSwitchNotice(snapshot({ setup: "connecting" })).title, /starting/);
  assert.match(contextSwitchNotice(snapshot({ queued: 2 })).detail, /remove/);
  assert.match(contextSwitchNotice(snapshot(), true).title, /wait/);
  assert.equal(contextSwitchNotice(snapshot({ phase: "completed", queued: 0 })), null);
});

test("only real, visible panel text holds the panel against the Quick Bubble shortcut", () => {
  assert.equal(draftHoldsPanel("half a question"), true);
  assert.equal(draftHoldsPanel("line one\nline two"), true);
  assert.equal(draftHoldsPanel(""), false);
  assert.equal(draftHoldsPanel("  \n\t "), false);
  assert.equal(draftHoldsPanel(undefined), false);
  // A saved conversation replaces the composer, so the text waits in the panel unseen either way.
  assert.equal(draftHoldsPanel("half a question", { readOnly: true }), false);
});
