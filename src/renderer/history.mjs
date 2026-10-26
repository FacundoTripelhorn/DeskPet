/**
 * History and read-only view helpers, derived only from the controller snapshot.
 * The renderer never reads conversation files; it only sees ids, titles, labels, and messages.
 */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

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

export function contextText(context) {
  if (!context) return "";
  return context.kind === "project" ? `Project: ${context.label}` : context.label;
}

/** Only the current conversation with an open Cursor session is shown as connected. */
export function historyBadge(item) {
  if (item.live) return { text: "Active", tone: "live" };
  if (item.current) return { text: "Current", tone: "current" };
  if (item.status === "interrupted") return { text: "Interrupted", tone: "interrupted" };
  return null;
}

export function historyEmptyText(history) {
  if (!history.loaded) return "Loading saved conversations…";
  return "No saved conversations yet. A conversation appears here after its first message.";
}

/** Short label under a message whose state is not obvious from its text. */
export function messageNote(message) {
  if (message.status === "queued") return "Queued";
  if (message.status === "unsent") return "Not sent";
  if (message.status === "interrupted") return "Interrupted before the reply finished";
  if (message.status === "cancelled") return "Stopped";
  if (message.status === "error") return "The reply did not finish";
  return null;
}

export function visibleMessages(messages) {
  return messages.filter((message) => message.role === "user" || message.content.length > 0
    || ["streaming", "interrupted", "cancelled", "error"].includes(message.status)
    || (message.steps?.length ?? 0) > 0);
}

/** The conversation on screen: a saved one (read-only) or the active one. */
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
 */
export function leaveOptions(snapshot) {
  const started = snapshot.sessions.length > 0 || Boolean(snapshot.setup) || snapshot.messages.length > 0;
  const busy = Boolean(snapshot.setup) || snapshot.phase === "working" || snapshot.phase === "stalled" || snapshot.queued > 0;
  return {
    back: started,
    newNeedsConfirm: started,
    canStartNew: !busy,
    busyReason: busy ? "Wait for the reply to finish, or cancel it, before starting a new conversation." : null,
  };
}

export function canRemove(item) {
  return !item.current;
}
