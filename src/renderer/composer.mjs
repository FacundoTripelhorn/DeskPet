// @ts-check
import { MenuKey } from "./menu-keys.mjs";

/**
 * The snapshot fields the composer's gating reads.
 * @typedef {Pick<import("./types").Snapshot, "sessions" | "phase" | "setup" | "viewing" | "queued">} ComposerSnapshot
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
    // New chat only moves focus to a draft: a reply, a queue or a start keeps running.
    canStartNew: started,
  };
}

/**
 * Whether the panel's unsent text should keep the global Quick Bubble shortcut from hiding
 * the panel. Hiding never deletes it (the hidden panel keeps its state), but the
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
  return event?.key === MenuKey.ENTER && !event.shiftKey && !event.altKey && !imeComposing(event);
}

/** The `keyCode` a browser reports for a key the IME is still processing. */
const IME_PROCESS_KEY_CODE = 229;

/**
 * Whether a key belongs to an IME composition (Enter confirming a candidate, arrows choosing one),
 * so a page must leave it to the IME.
 * @param {ComposerKey | null | undefined} event
 */
export function imeComposing(event) {
  return Boolean(event?.isComposing || event?.nativeEvent?.isComposing
    || event?.keyCode === IME_PROCESS_KEY_CODE || event?.nativeEvent?.keyCode === IME_PROCESS_KEY_CODE);
}

/**
 * Explain why the project picker is unavailable rather than burying the reason under disabled
 * choices. A context change only opens a draft in the other context: the conversation that was
 * shown keeps running, its reply, queue or start included, so only another navigation still
 * finishing holds it back.
 * @param {boolean} [navigating]
 * @returns {{ title: string, detail: string } | null}
 */
export function contextSwitchNotice(navigating = false) {
  if (navigating) return {
    title: "Please wait",
    detail: "Another action is finishing. You can switch projects when it completes.",
  };
  return null;
}
