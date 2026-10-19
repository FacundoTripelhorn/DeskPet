import assert from "node:assert/strict";
import test from "node:test";
import { composerState, resizeComposer, restoreDraft } from "./composer.mjs";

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

test("composer grows only when the draft requires it, caps at 112 DIP, and shrinks again", () => {
  let height = 38;
  const textarea = { style: {}, get scrollHeight() { return height; } };
  resizeComposer(textarea);
  assert.equal(textarea.style.height, "38px");
  height = 82;
  resizeComposer(textarea);
  assert.equal(textarea.style.height, "82px");
  height = 500;
  resizeComposer(textarea);
  assert.equal(textarea.style.height, "112px");
  height = 28;
  resizeComposer(textarea);
  assert.equal(textarea.style.height, "38px");
  assert.doesNotThrow(() => resizeComposer(null));
});
