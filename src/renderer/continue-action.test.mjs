import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  continueBusyAfterNavigation,
  continueClickAllowed,
  continueInFlight,
  shouldAdoptContinueResult,
  shouldApplyContinueOutcome,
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
  assert.deepEqual(continueBusyAfterNavigation("a", "b"), { continueBusyId: null, abandoned: true });
  assert.deepEqual(continueBusyAfterNavigation("a", "a"), { continueBusyId: "a", abandoned: false });
  assert.deepEqual(continueBusyAfterNavigation(null, "a"), { continueBusyId: null, abandoned: false });
});

test("after abandon (busy cleared by navigation), Continue is actionable again", () => {
  const busyWhileOnA = "a";
  const { continueBusyId: afterSelectB, abandoned } = continueBusyAfterNavigation(busyWhileOnA, "b");
  assert.equal(afterSelectB, null);
  assert.equal(abandoned, true, "caller must retire continueAttempt when abandoning");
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

test("an abandoned Continue IPC must not apply UI when a newer attempt owns the click", () => {
  const onScreen = { viewing: { id: "a" }, conversation: { id: "draft" } };
  // A→B→A: first request settles ok while retry (attempt 2) is current; A is visible again.
  assert.equal(shouldApplyContinueOutcome({
    requestId: "a",
    snapshot: onScreen,
    attempt: 1,
    currentAttempt: 2,
  }), false, "must not close History or clear errors for an abandoned restore");
  assert.equal(shouldApplyContinueOutcome({
    requestId: "a",
    snapshot: onScreen,
    attempt: 2,
    currentAttempt: 2,
  }), true);
  assert.equal(shouldApplyContinueOutcome({
    requestId: "a",
    snapshot: { viewing: { id: "b" }, conversation: { id: "draft" } },
    attempt: 2,
    currentAttempt: 2,
  }), false);
});

test("returning to A without a new Continue click must not adopt the abandoned IPC", () => {
  // Continue A (attempt 1) → navigate away retires ownership → return to A → late ok must not apply.
  let attempt = 1;
  const leave = continueBusyAfterNavigation("a", "draft");
  assert.equal(leave.abandoned, true);
  if (leave.abandoned) attempt += 1;
  assert.equal(shouldApplyContinueOutcome({
    requestId: "a",
    snapshot: { viewing: { id: "a" }, conversation: { id: "draft" } },
    attempt: 1,
    currentAttempt: attempt,
  }), false, "A→empty→A without a second click must not close History");
});

test("a reply or setup elsewhere never blocks Continue; the restore in flight still does", () => {
  /** @type {import("./continue-action.mjs").ContinueClick} */
  const shown = { available: true, resumeState: "idle", continueBusyId: null, conversationId: "b" };
  // The click carries no running or setup state of the focused conversation: nothing about it can hold the restore.
  assert.equal(continueClickAllowed(shown), true);
  // The gate for this restore itself stays.
  assert.equal(continueClickAllowed({ ...shown, continueBusyId: "b" }), false);
  assert.equal(continueClickAllowed({ ...shown, resumeState: "resuming" }), false);
  assert.equal(continueClickAllowed({ ...shown, navigationBusy: true }), false);
  assert.equal(continueClickAllowed({ ...shown, available: false }), false);
  // Another conversation's Continue in flight does not hold this one.
  assert.equal(continueClickAllowed({ ...shown, continueBusyId: "a" }), true);
});

test("the panel's Continue button and its click pass the same gate, and never ask to wait for the reply", () => {
  const panel = readFileSync(new URL("./panel-main.tsx", import.meta.url), "utf8");
  assert.equal(panel.match(/continueClickAllowed\(\{/g)?.length, 2);
  assert.doesNotMatch(panel, /severalSessions|multiSession/);
  assert.doesNotMatch(panel, /Wait for the current reply to finish before continuing in Cursor/);
});
