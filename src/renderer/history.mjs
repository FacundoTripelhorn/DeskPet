// @ts-check
import { ContextKind } from "../app/context-kind.mjs";
import { allowsSeveral } from "../app/session-limits.mjs";

/**
 * History and read-only view helpers, derived only from the controller snapshot.
 * The renderer never reads conversation files; it only sees ids, titles, labels, and messages.
 */

/**
 * @typedef {import("./types").Snapshot} Snapshot
 * @typedef {import("./types").ChatMessage} ChatMessage
 * @typedef {import("./types").ConversationContext} ConversationContext
 * @typedef {import("./types").HistoryItem} HistoryItem
 * @typedef {{ text: string, tone: string }} StatusLabel
 */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * How long ago `ms` was, as History shows it: "Just now", "3 min ago", "Yesterday", "Mar 4".
 * @param {number} ms
 * @param {number} [now]
 */
export function relativeTime(ms, now = Date.now()) {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const age = Math.max(0, now - ms);
  if (age < MINUTE) return "Just now";
  if (age < HOUR) return `${Math.floor(age / MINUTE)} min ago`;
  if (age < DAY) return `${Math.floor(age / HOUR)} h ago`;
  if (age < 2 * DAY) return "Yesterday";
  if (age < 7 * DAY) return `${Math.floor(age / DAY)} days ago`;
  const date = new Date(ms);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return `${MONTHS[date.getMonth()]} ${date.getDate()}${sameYear ? "" : `, ${date.getFullYear()}`}`;
}

/**
 * The context's name as the header and the bubbles show it: "General" or the project folder.
 * @param {ConversationContext | null | undefined} context
 */
export function shortContextLabel(context) {
  if (!context) return "";
  return context.kind === ContextKind.GENERAL ? "General" : (context.label ?? "");
}

/**
 * The context chip's text: "Project: <folder>" or the General chat's label.
 * @param {ConversationContext | null | undefined} context
 */
export function contextText(context) {
  if (!context) return "";
  return context.kind === "project" ? `Project: ${context.label}` : context.label;
}

/**
 * Only the current conversation with an open Cursor session is shown as connected.
 * @param {HistoryItem} item
 * @returns {StatusLabel | null}
 */
export function historyBadge(item) {
  if (item.live) return { text: "Active", tone: "live" };
  if (item.current) return { text: "Current", tone: "current" };
  if (item.status === "interrupted") return { text: "Interrupted", tone: "interrupted" };
  return null;
}

/** @param {Snapshot["history"]} history */
export function historyEmptyText(history) {
  if (!history.loaded) return "Loading saved conversations…";
  return "No saved conversations yet. A conversation appears here after its first message.";
}

/**
 * Short label under a message whose state is not obvious from its text.
 * @param {ChatMessage} message
 * @returns {string | null}
 */
export function messageNote(message) {
  if (message.status === "queued") return "Queued";
  if (message.status === "unsent") return "Not sent";
  if (message.status === "interrupted") return "Interrupted before the reply finished";
  if (message.status === "cancelled") return "Stopped";
  if (message.status === "error") return "The reply did not finish";
  return null;
}

/**
 * The messages worth drawing: every user message, and replies with text, steps or a state to show.
 * @param {ChatMessage[]} messages
 */
export function visibleMessages(messages) {
  return messages.filter((message) => message.role === "user" || message.content.length > 0
    || ["streaming", "interrupted", "cancelled", "error"].includes(message.status)
    || (message.steps?.length ?? 0) > 0);
}

/**
 * The conversation on screen: a saved one (read-only) or the active one.
 * @param {Snapshot} snapshot
 */
export function displayed(snapshot) {
  const viewing = snapshot.viewing;
  if (viewing) {
    return {
      readOnly: true,
      id: viewing.id,
      title: viewing.title,
      context: viewing.context,
      status: viewing.status,
      updatedAt: viewing.updatedAt,
      note: viewing.note,
      resume: viewing.resume ?? null,
      messages: visibleMessages(viewing.messages),
    };
  }
  return {
    readOnly: false,
    id: snapshot.conversation.id,
    title: snapshot.conversation.title,
    context: snapshot.context,
    status: snapshot.conversation.status,
    updatedAt: null,
    note: null,
    resume: null,
    messages: visibleMessages(snapshot.messages),
  };
}

/**
 * Header status while a saved conversation is on screen. Resume waiting reuses the same
 * Connecting / Restoring language as a first message, not a separate "Saved" + "Resuming" stack.
 * @param {Pick<Snapshot, "setup" | "viewing"> | null | undefined} snapshot
 * @param {Snapshot["viewing"] | undefined} [viewing]
 * @returns {StatusLabel | null}
 */
export function viewingHeaderStatus(snapshot, viewing = snapshot?.viewing) {
  if (!viewing) return null;
  const resume = viewing.resume;
  if (resume?.state === "resuming" || snapshot?.setup) {
    if (snapshot?.setup === "connecting") return { text: "Connecting to Cursor…", tone: "setup" };
    if (snapshot?.setup === "starting") return { text: "Restoring session…", tone: "setup" };
    return { text: "Restoring session…", tone: "setup" };
  }
  if (resume?.state === "failed") return { text: "Couldn't restore", tone: "attention" };
  return { text: "Saved conversation", tone: "saved" };
}

/**
 * What leaving a saved conversation offers. With an active conversation that
 * has started, the user can go back to it; otherwise the empty chat is one
 * click away. `confirm` means starting over ends the active session.
 * @param {Snapshot} snapshot
 */
export function leaveOptions(snapshot) {
  const started = snapshot.sessions.length > 0 || Boolean(snapshot.setup) || snapshot.messages.length > 0;
  // Several live sessions: New conversation only moves focus to a draft. The
  // conversation that was shown keeps running in Active now, so nothing needs confirming.
  if (allowsSeveral(snapshot.capacity?.limit)) {
    return { back: started, newNeedsConfirm: false, canStartNew: true, busyReason: null };
  }
  const busy = Boolean(snapshot.setup) || snapshot.phase === "working" || snapshot.phase === "stalled" || snapshot.queued > 0;
  return {
    back: started,
    newNeedsConfirm: started,
    canStartNew: !busy,
    busyReason: busy ? "Wait for the reply to finish, or cancel it, before starting a new conversation." : null,
  };
}

/**
 * The conversation on screen and any conversation with a live Cursor session stay (main refuses both).
 * @param {Pick<HistoryItem, "current" | "live">} item
 */
export function canRemove(item) {
  return !item.current && !item.live;
}

/**
 * Why Remove is or is not available for a History row.
 * @param {Pick<HistoryItem, "current" | "live">} item
 */
export function removeTitle(item) {
  if (canRemove(item)) return "Remove DeskPet's saved copy";
  return item.current ? "Start a new conversation first, then remove this one." : "End its Cursor session first, then remove it.";
}
