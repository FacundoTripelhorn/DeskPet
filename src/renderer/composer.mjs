// @ts-check
import { allowsSeveral } from "../app/session-limits.mjs";

/**
 * The snapshot fields the composer's gating reads.
 * The session limit is optional: without it the single-session rules apply.
 * @typedef {Pick<import("./types").Snapshot, "sessions" | "phase" | "setup" | "viewing" | "queued">
 *   & Partial<Pick<import("./types").Snapshot, "capacity">>} ComposerSnapshot
 * The snapshot fields the project picker's gating reads; tests pass partial ones.
 * @typedef {Partial<Pick<import("./types").Snapshot, "capacity" | "sessions" | "setup" | "phase" | "queued">>} ContextSnapshot
 * The key event fields Send reads, from React's keyboard event or a test.
 * @typedef {{ key: string, shiftKey: boolean, altKey: boolean, isComposing?: boolean, keyCode?: number,
 *   nativeEvent?: { isComposing?: boolean, keyCode?: number } }} ComposerKey
 */

/**
 * Composer gating, derived only from the controller snapshot.
 * "Setting up" is `snapshot.setup`, which the controller sets before its first
 * await and clears once the session exists or setup fails. A send that slips in
 * before that snapshot arrives joins the same pending setup in the controller.
 * @param {ComposerSnapshot} snapshot
 * @param {string} text
 */
export function composerState(snapshot, text) {
  const hasSession = snapshot.sessions.length > 0;
  const active = snapshot.sessions.some((session) => session.active);
  const ended = hasSession && !active;
  const running = snapshot.phase === "working" || snapshot.phase === "stalled";
  const settingUp = Boolean(snapshot.setup);
  const started = hasSession || settingUp;
  // A saved conversation on screen is read-only; sending never continues it.
  const viewing = Boolean(snapshot.viewing);
  return {
    hasSession,
    active,
    ended,
    running,
    settingUp,
    started,
    viewing,
    canSend: typeof text === "string" && text.trim().length > 0 && !settingUp && !ended && !viewing,
    sendLabel: running ? "Queue" : "Send",
    // With several sessions, New chat only moves focus to a draft: the reply keeps running.
    canStartNew: started && (allowsSeveral(snapshot.capacity?.limit) || (!settingUp && !running && snapshot.queued === 0)),
  };
}

/**
 * Whether the panel's unsent text should keep the global Quick Bubble shortcut from hiding
 * the panel (Issue #33). Hiding never deletes it (the hidden panel keeps its state), but the
 * person would lose sight of it. Whitespace is not a draft, and while a saved conversation
 * is on screen the composer is replaced, so the text is not visible to keep in view anyway.
 * @param {string} text
 * @param {{ readOnly?: boolean }} [options]
 */
export function draftHoldsPanel(text, { readOnly = false } = {}) {
  return typeof text === "string" && text.trim() !== "" && readOnly !== true;
}

/**
 * Put an unsent message back without dropping anything typed since.
 * @param {string} current
 * @param {string} outgoing
 */
export function restoreDraft(current, outgoing) {
  return current.trim() ? `${outgoing}\n${current}` : outgoing;
}

/**
 * Keep the composer one line until a draft actually needs more room.
 * Scroll after 128 DIP instead of taking over the conversation viewport.
 * The renderer calls this after draft changes (including failed-send restores).
 * The Quick Bubble passes its own, smaller bounds.
 * @param {HTMLTextAreaElement | null | undefined} textarea
 * @param {{ min?: number, max?: number }} [bounds] height limits in DIP
 */
export function resizeComposer(textarea, { min = 56, max = 128 } = {}) {
  if (!textarea) return;
  textarea.style.height = "auto";
  const next = Math.min(max, Math.max(min, textarea.scrollHeight));
  textarea.style.height = `${next}px`;
}

/**
 * IME composition and Shift+Enter must not submit. Ctrl+Enter remains supported
 * for people who already use the old shortcut, but plain Enter is the default.
 * @param {ComposerKey | null | undefined} event
 */
export function shouldSendOnKey(event) {
  return event?.key === "Enter" && !event.shiftKey && !event.altKey
    && !event.isComposing && !event.nativeEvent?.isComposing
    && event.keyCode !== 229 && event.nativeEvent?.keyCode !== 229;
}

/**
 * A context change needs explicit confirmation once a Cursor session exists. With several live
 * sessions it only opens a draft in the other context; the conversation that was
 * shown keeps running in Active now, so there is nothing to confirm.
 * @param {ContextSnapshot | null | undefined} snapshot
 */
export function contextChangeNeedsConfirmation(snapshot) {
  if (allowsSeveral(snapshot?.capacity?.limit)) return false;
  return Boolean(snapshot?.sessions?.length || snapshot?.setup);
}

/**
 * Explain why the project picker is unavailable rather than burying the reason under disabled choices.
 * @param {ContextSnapshot | null | undefined} snapshot
 * @param {boolean} [navigating]
 * @returns {{ title: string, detail: string } | null}
 */
export function contextSwitchNotice(snapshot, navigating = false) {
  if (navigating) return {
    title: "Please wait",
    detail: "Another action is finishing. You can switch projects when it completes.",
  };
  // Several live sessions: switching never interrupts the reply, the queue or the setup.
  if (allowsSeveral(snapshot?.capacity?.limit)) return null;
  if (snapshot?.setup) return {
    title: "Conversation is starting",
    detail: "Wait until the Cursor session finishes starting before switching projects.",
  };
  if (snapshot?.phase === "working" || snapshot?.phase === "stalled") return {
    title: "Can't switch projects during a reply",
    detail: "Dinosaurio is still working. Wait for the reply to finish, or use Stop in the chat before switching projects.",
  };
  if ((snapshot?.queued ?? 0) > 0) return {
    title: "Messages are still queued",
    detail: "Wait for queued messages to finish, or remove them from the chat before switching projects.",
  };
  return null;
}
