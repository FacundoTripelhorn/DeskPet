/**
 * Quick Bubble decisions (Issue #17), derived only from the controller snapshot and
 * plain input events. Pure, so the rules that matter for safety are testable without
 * a browser: what the bubble shows, when it dismisses, and when it may take focus.
 *
 * Nothing here talks to Cursor. Dismissing the bubble is presentation only; stopping
 * work is the separate Stop action.
 */
import { composerState } from "./composer.mjs";
import { connectionNotice, panelStatus, visibleError } from "./connection.mjs";
import { visibleMessages as nonEmptyMessages } from "./history.mjs";

/** DESIGN 6.10: a reply longer than about this, or one with code or a table, is easier to read in the panel. */
export const LONG_REPLY_CHARS = 260;
/** The bubble is a glance, not a log: it shows the latest exchange and at most this many messages. */
export const MAX_VISIBLE_MESSAGES = 4;

/**
 * The messages the bubble shows: the latest message the person sent (and anything
 * after it, so queued follow-ups and the streaming reply are visible), capped.
 * A queued message is not "the latest exchange" yet, so the reply it follows stays on screen.
 */
export function bubbleMessages(allMessages) {
  const messages = Array.isArray(allMessages) ? nonEmptyMessages(allMessages) : [];
  if (messages.length === 0) return [];
  let start = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === "user" && message.status !== "queued" && message.status !== "pending") {
      start = index;
      break;
    }
  }
  const from = start === -1 ? Math.max(0, messages.length - MAX_VISIBLE_MESSAGES) : start;
  return messages.slice(from).slice(-MAX_VISIBLE_MESSAGES);
}

/** True for a reply that is long, or has code, a table or many steps, so "Continue in panel" is worth pointing at. */
export function replyNeedsPanel(message) {
  if (!message || message.role !== "assistant") return false;
  const content = typeof message.content === "string" ? message.content : "";
  if (content.length > LONG_REPLY_CHARS) return true;
  if (content.includes("```")) return true;
  if (/^\s*\|.+\|\s*$/m.test(content) && /^\s*\|?\s*:?-{3,}/m.test(content)) return true;
  return (message.steps?.length ?? 0) > 4;
}

/**
 * Unread replies the bubble shows whole (Issue #26): finished, in the bubble's messages, short
 * and plain enough that "Continue in panel" is not offered, and without tool steps, because the
 * bubble draws a reply's text but not its steps (Codex review on #45). A long reply, one with
 * code or a table, or one with steps stays unread until the panel, which shows all of it, does.
 * The page still checks that the reply's end is inside the thread before reporting.
 */
export function bubbleReadableReplies(snapshot) {
  const unread = new Set(snapshot?.conversation?.unreadMessageIds ?? []);
  if (unread.size === 0) return [];
  return bubbleMessages(snapshot.messages)
    .filter((message) => message.role === "assistant"
      && message.status === "complete"
      && unread.has(message.id)
      && (message.steps?.length ?? 0) === 0
      && !replyNeedsPanel(message))
    .map((message) => message.id);
}

/**
 * Everything the bubble renders, as plain data.
 * `draft` is the unsent text, only used to decide whether Send is enabled.
 */
export function quickBubbleModel(snapshot, draft = "") {
  const composer = composerState(snapshot, draft);
  const status = panelStatus(snapshot);
  const messages = bubbleMessages(snapshot.messages);
  const latestReply = [...messages].reverse().find((message) => message.role === "assistant");
  const label = snapshot.context?.label === "General chat" ? "General" : (snapshot.context?.label ?? "General");
  const working = composer.running;
  const placeholder = composer.viewing ? "Showing a saved conversation in the panel"
    : composer.ended ? "This conversation ended. Start a new one in the panel"
      : working ? "Add another message…" : "Write to Dinosaurio…";
  return {
    messages,
    status,
    context: { label, kind: snapshot.context?.kind ?? "general" },
    composer,
    working,
    placeholder,
    // The composer stays usable while a turn runs, because follow-ups queue in order.
    inputDisabled: composer.ended || composer.viewing,
    // Stop is real only while a turn is running or messages wait behind it.
    canStop: working,
    queued: snapshot.queued ?? 0,
    suggestPanel: replyNeedsPanel(latestReply),
    empty: messages.length === 0,
  };
}

/**
 * Esc dismisses the bubble, but never while the person is composing with an IME,
 * and never when something inside already handled it. It does not stop agent work.
 */
export function shouldDismissOnKey(event) {
  if (!event || event.key !== "Escape") return false;
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return false;
  return true;
}

/**
 * A pointer press dismisses the bubble when it lands outside the bubble. A press on the
 * cat is a click on Dinosaurio (it toggles), not an outside click.
 */
export function shouldDismissOnPointer({ insideBubble, overCat }) {
  return !insideBubble && !overCat;
}

/** How long after opening a blur is treated as the focus handoff instead of the person leaving. */
export const BLUR_GRACE_MS = 150;

/**
 * What a blur means. The bubble just opened and the window is still taking focus, so an early
 * blur is not ignored: it is re-checked when the grace ends (`retryIn`), and only a window that
 * is still unfocused then dismisses. Pure, so the timing is testable with a fake clock.
 */
export function blurDecision({ open, openedAt, now, grace = BLUR_GRACE_MS }) {
  if (!open) return { dismiss: false, retryIn: 0 };
  const left = grace - (now - openedAt);
  return left > 0 ? { dismiss: false, retryIn: left } : { dismiss: true, retryIn: 0 };
}

/**
 * Owns the blur-to-dismiss timing for one open bubble. A blur inside the grace period starts one
 * timer that dismisses if the window is still unfocused when it fires; regaining focus, a later
 * blur, or `dispose()` (the bubble closing or reopening) clears it, so none can fire late.
 * All effects are injected, so the tests drive it with a fake clock.
 */
export function createBlurGuard({ openedAt, now, hasFocus, dismiss, setTimer, clearTimer, grace = BLUR_GRACE_MS }) {
  let timer = null;
  const clear = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
  return {
    onBlur() {
      clear();
      const decision = blurDecision({ open: true, openedAt, now: now(), grace });
      if (decision.dismiss) {
        dismiss();
        return;
      }
      timer = setTimer(() => {
        timer = null;
        if (!hasFocus()) dismiss();
      }, decision.retryIn);
    },
    onFocus: clear,
    dispose: clear,
    get pending() {
      return timer !== null;
    },
  };
}

/**
 * The notice and the error line the bubble shows. A first-send failure about the CLI, login or
 * connection arrives twice (as the send's error and as the snapshot's status error) and the notice
 * already explains it, so it shows once, as the notice. Other send and run errors still show.
 * The main process tidies whitespace in an error before the renderer sees it, so compare tidied text.
 */
export function bubbleAlerts(snapshot, actionError = /** @type {string | null} */ (null)) {
  const notice = connectionNotice(snapshot);
  const tidy = (text) => (typeof text === "string" ? text.replace(/\s+/g, " ").trim() : text);
  const sameAsSnapshot = Boolean(actionError) && tidy(actionError) === tidy(snapshot.error);
  const error = visibleError(snapshot, sameAsSnapshot ? snapshot.error : actionError, notice);
  return { notice, error };
}

/**
 * What Stop did. A failed or thrown cancel keeps its error and lets the person try Stop again;
 * only a successful one waits for the snapshot to show the turn has ended.
 */
export function cancelOutcome(result, { threw = false } = {}) {
  const fallback = "Could not stop the reply.";
  if (threw || !result) return { ok: false, error: fallback };
  if (result.ok) return { ok: true, error: null };
  return { ok: false, error: typeof result.error === "string" && result.error ? result.error : fallback };
}

/**
 * Whether the pet window should be click-through at this pointer position. Only the cat's pixels and
 * the bubble (and the reply preview) take clicks, so leaving them for the transparent margin around
 * the bubble must hand clicks back to the desktop. A drag in progress keeps the window solid.
 */
export function shouldPassThrough({ insideBubble, overCat, dragging }) {
  if (dragging) return false;
  return !(insideBubble || overCat);
}

/**
 * What a click on Dinosaurio (a press that did not become a drag) does, in order:
 * nothing open: open the bubble, and focus the composer because the person just clicked;
 * bubble open: go to the panel on the same conversation (docs/interface.md 6.10);
 * panel open: close the panel (docs/interface.md 8). Closing never stops running work.
 */
export function catClickAction(open, panelOpen = false) {
  if (panelOpen) return { action: "close-panel", focusComposer: false };
  return open ? { action: "panel", focusComposer: false } : { action: "open", focusComposer: true };
}

/**
 * The reply as the bubble shows it: fenced code becomes "[code]" (an unfinished fence
 * too, while it streams), and runs of blank lines collapse. Plain text only, so nothing
 * from the model is ever rendered as markup in the click-through window.
 */
export function bubbleText(content) {
  if (typeof content !== "string") return "";
  return content
    .replace(/```[\s\S]*?(```|$)/g, "[code]")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Focus the composer only when this open came from the person's own click. */
export function shouldFocusComposer({ open, requested }) {
  return open === true && requested === true;
}
