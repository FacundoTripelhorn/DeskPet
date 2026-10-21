/**
 * Quick Bubble decisions (Issue #17), derived only from the controller snapshot and
 * plain input events. Pure, so the rules that matter for safety are testable without
 * a browser: what the bubble shows, when it dismisses, and when it may take focus.
 *
 * Nothing here talks to Cursor. Dismissing the bubble is presentation only; stopping
 * work is the separate Stop action.
 */
import { composerState } from "./composer.mjs";
import { panelStatus } from "./connection.mjs";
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

/**
 * The window losing focus means the person clicked something else (the pet window
 * is click-through outside its bubble and cat, so an outside click lands in another app).
 * Opening and closing the window's own focus must not dismiss a bubble that just opened.
 */
export function shouldDismissOnBlur({ open, openedAt, now, grace = 150 }) {
  if (!open) return false;
  return now - openedAt >= grace;
}

/**
 * What a click on Dinosaurio (a press that did not become a drag) does.
 * Closed: open the bubble, and focus the composer because the person just clicked.
 * Open: go to the panel on the same conversation (docs/DESIGN.md 6.10).
 */
export function catClickAction(open) {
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
