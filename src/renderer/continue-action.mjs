/**
 * Continue-in-Cursor click / busy coordination (Issue #7).
 *
 * Local `continueBusyId` prevents double-starting one attempt before the snapshot
 * flips to `resuming`. It must not outlive an abandoned restore: navigating away
 * clears it so returning to that conversation can retry. Stale IPC results still
 * check whether that conversation is on screen before mutating panel UI.
 */

/** True while Continue should look and act non-actionable for this saved conversation. */
export function continueInFlight({ conversationId, resumeState, continueBusyId, localBusy = false }) {
  if (!conversationId) return false;
  if (resumeState === "resuming") return true;
  if (localBusy) return true;
  return continueBusyId === conversationId;
}

/**
 * @typedef {object} ContinueClick
 * @property {boolean} available main says a real `session/load` can be attempted
 * @property {import("./types").ResumeState | null} resumeState
 * @property {string | null} continueBusyId the conversation whose Continue IPC is in flight
 * @property {string | null} conversationId the saved conversation on screen
 * @property {boolean} [navigationBusy]
 */

/**
 * Whether a click may start (or share) a Continue attempt.
 * `resume.state === "resuming"` is handled by the controller (shared promise);
 * the renderer should not send a second IPC for that. A restore takes its own slot, so a reply
 * or a start in the focused conversation never holds it back; main still refuses it at capacity
 * or on a held folder, before anything starts.
 * @param {ContinueClick} click
 */
export function continueClickAllowed({
  available,
  resumeState,
  continueBusyId,
  conversationId,
  navigationBusy = false,
}) {
  if (!conversationId || !available) return false;
  if (resumeState === "resuming") return false;
  if (navigationBusy) return false;
  if (continueBusyId === conversationId) return false;
  return true;
}

/**
 * After History selection changes, drop busy for a conversation that is no longer
 * on screen. An abandoned restore must not leave Continue silently dead on return.
 * When `abandoned` is true, bump `continueAttempt` so a late IPC cannot close History
 * after the user returns without clicking Continue again.
 */
export function continueBusyAfterNavigation(continueBusyId, shownId) {
  if (!continueBusyId) return { continueBusyId: null, abandoned: false };
  if (shownId !== continueBusyId) return { continueBusyId: null, abandoned: true };
  return { continueBusyId, abandoned: false };
}

/** Adopt a Continue IPC outcome only while that conversation is still the one on screen. */
export function shouldAdoptContinueResult(requestId, snapshot) {
  if (!requestId || !snapshot) return false;
  return snapshot.viewing?.id === requestId || snapshot.conversation?.id === requestId;
}

/**
 * Apply success/error UI (close History, set actionError) only for the click that is still
 * current. An abandoned A→B→A IPC can resolve `ok` when `runContinue` returns on token mismatch;
 * without this check it would close History while a newer Continue is still pending.
 */
export function shouldApplyContinueOutcome({ requestId, snapshot, attempt, currentAttempt }) {
  if (attempt !== currentAttempt) return false;
  return shouldAdoptContinueResult(requestId, snapshot);
}
