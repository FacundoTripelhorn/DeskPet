import assert from "node:assert/strict";
import test from "node:test";
import {
  continueBusyAfterNavigation,
  continueClickAllowed,
  continueInFlight,
  shouldAdoptContinueResult,
} from "./continue-action.mjs";

test("Continue is in flight while the snapshot says resuming or local busy matches", () => {
  assert.equal(continueInFlight({ conversationId: "a", resumeState: "resuming", continueBusyId: null }), true);
  assert.equal(continueInFlight({ conversationId: "a", resumeState: "idle", continueBusyId: "a" }), true);
  assert.equal(continueInFlight({ conversationId: "a", resumeState: "idle", continueBusyId: null, localBusy: true }), true);
  assert.equal(continueInFlight({ conversationId: "a", resumeState: "idle", continueBusyId: "b" }), false);
  assert.equal(continueInFlight({ conversationId: "a", resumeState: "failed", continueBusyId: null }), false);
});

test("a second click is refused while local busy still names this conversation", () => {
  assert.equal(continueClickAllowed({
    available: true,
    resumeState: "idle",
    continueBusyId: "a",
    conversationId: "a",
  }), false);
  assert.equal(continueClickAllowed({
    available: true,
    resumeState: "resuming",
    continueBusyId: null,
    conversationId: "a",
  }), false);
  assert.equal(continueClickAllowed({
    available: true,
    resumeState: "idle",
    continueBusyId: null,
    conversationId: "a",
  }), true);
});

test("navigating away clears Continue busy so returning can retry", () => {
  assert.equal(continueBusyAfterNavigation("a", "b"), null);
  assert.equal(continueBusyAfterNavigation("a", "a"), "a");
  assert.equal(continueBusyAfterNavigation(null, "a"), null);
});

test("after abandon (busy cleared by navigation), Continue is actionable again", () => {
  const busyWhileOnA = "a";
  const afterSelectB = continueBusyAfterNavigation(busyWhileOnA, "b");
  assert.equal(afterSelectB, null);
  assert.equal(continueClickAllowed({
    available: true,
    resumeState: "idle",
    continueBusyId: afterSelectB,
    conversationId: "a",
  }), true);
  assert.equal(continueInFlight({
    conversationId: "a",
    resumeState: "idle",
    continueBusyId: afterSelectB,
  }), false, "button must not look enabled while silently ignoring clicks");
});

test("stale Continue results apply only to the conversation still on screen", () => {
  assert.equal(shouldAdoptContinueResult("a", { viewing: { id: "a" }, conversation: { id: "draft" } }), true);
  assert.equal(shouldAdoptContinueResult("a", { viewing: null, conversation: { id: "a" } }), true);
  assert.equal(shouldAdoptContinueResult("a", { viewing: { id: "b" }, conversation: { id: "draft" } }), false);
  assert.equal(shouldAdoptContinueResult("a", { viewing: null, conversation: { id: "b" } }), false);
});
