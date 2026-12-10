// @ts-check
import { LiveStatus } from "../app/live-status.mjs";
import { allowsSeveral } from "../app/session-limits.mjs";
import { composerState } from "./composer.mjs";
import { historyEmptyText, shortContextLabel } from "./history.mjs";

/**
 * Active now, capacity and the focus-first End session, with several live conversations.
 * Derived only from the controller snapshot; nothing here talks to main or holds a process.
 * Every conversation id the panel sends comes from the snapshot it rendered, never from input.
 */

/**
 * The snapshot fields read here; tests pass partial snapshots.
 * @typedef {Partial<import("./types").Snapshot>} SnapshotView
 * @typedef {{ text: string, tone: string }} StatusLabel
 * @typedef {{ conversationId: string, sessionId: string, stopRunning: boolean }} EndConfirm
 * End session also reads the composer's running state, so it needs those fields too.
 * @typedef {SnapshotView & import("./composer.mjs").ComposerSnapshot} EndSnapshot
 */

/**
 * Several conversations can be live at once. With one, the panel keeps its single-session flow.
 * @param {SnapshotView | null | undefined} snapshot
 */
export function multiSession(snapshot) {
  return allowsSeveral(snapshot?.capacity?.limit);
}

/**
 * The word and tone for a live row (architecture §5.3). Tones map to the header's status dots,
 * so no new colour is introduced. Unknown values read as plainly active rather than guessing.
 */
/** @type {Record<string, StatusLabel>} */
const STATUS = {
  [LiveStatus.STARTING]: { text: "Starting", tone: "setup" },
  [LiveStatus.RESTORING]: { text: "Restoring", tone: "setup" },
  [LiveStatus.WORKING]: { text: "Working", tone: "working" },
  [LiveStatus.NEEDS_YOU]: { text: "Needs you", tone: "needs" },
  [LiveStatus.COMPLETED]: { text: "Completed", tone: "ready" },
  [LiveStatus.READY]: { text: "Ready", tone: "ready" },
  [LiveStatus.FAILED]: { text: "Failed", tone: "error" },
  [LiveStatus.START_FAILED]: { text: "Couldn't start", tone: "error" },
  [LiveStatus.DISCONNECTED]: { text: "Disconnected", tone: "disconnected" },
  [LiveStatus.ENDING]: { text: "Ending", tone: "saved" },
};

/**
 * @param {string} status
 * @returns {StatusLabel}
 */
export function liveStatus(status) {
  return STATUS[status] ?? { text: "Active", tone: "ready" };
}

/** States in which the row still has a Cursor session that End session can act on. */
/** @type {Set<string>} */
const ENDABLE = new Set([LiveStatus.WORKING, LiveStatus.NEEDS_YOU, LiveStatus.COMPLETED, LiveStatus.READY, LiveStatus.FAILED]);

/**
 * @typedef {import("./types").LiveConversation & {
 *   shown: boolean,
 *   label: { text: string, tone: string },
 *   canEnd: boolean,
 * }} ActiveRow
 */

/**
 * The Active now group in History. It appears once something runs in the background: a live
 * conversation that is not the one on screen. With only the shown conversation live, History
 * already marks it Active, so the group would repeat it.
 * @param {import("./types").Snapshot} snapshot
 * @returns {{ visible: boolean, rows: ActiveRow[], capacity: { text: string, label: string, full: boolean } | null }}
 */
export function activeNow(snapshot) {
  const live = Array.isArray(snapshot?.live) ? snapshot.live : [];
  const visible = multiSession(snapshot) && live.some((row) => !row.focused);
  if (!visible) return { visible: false, rows: [], capacity: null };
  const shownId = snapshot.viewing ? null : snapshot.conversation?.id ?? null;
  return {
    visible: true,
    rows: live.map((row) => ({
      ...row,
      shown: row.conversationId === shownId,
      label: liveStatus(row.status),
      canEnd: ENDABLE.has(row.status),
    })),
    capacity: capacityText(snapshot.capacity),
  };
}

/**
 * The conversation the panel header's **End session…** acts on, or null when there is nothing to
 * end. Only with several sessions allowed (limit 1 keeps its single-session panel), only for the
 * focused conversation on screen (never a saved view), and only while its live row holds a Cursor
 * session that Active now would offer to end, bound to a runtime instance.
 * @param {SnapshotView | null | undefined} snapshot
 * @returns {string | null}
 */
export function headerEndSession(snapshot) {
  if (!snapshot || !multiSession(snapshot) || snapshot.viewing) return null;
  const id = snapshot.conversation?.id;
  const live = Array.isArray(snapshot.live) ? snapshot.live : [];
  const row = live.find((candidate) => candidate.conversationId === id && candidate.focused);
  if (!id || !row || !ENDABLE.has(row.status)) return null;
  return typeof snapshot.activeSessionId === "string" && snapshot.activeSessionId ? id : null;
}

/** What History's ordinary list says when every saved conversation is in Active now. */
export const NO_OTHER_CONVERSATIONS = "No other conversations.";

/**
 * History's ordinary list. While the Active now group shows, a conversation listed there is not
 * repeated below it (the list is headed "Other conversations"). With the group hidden, every
 * conversation stays, so the one live conversation on screen keeps its row.
 * @param {import("./types").Snapshot} snapshot
 * @returns {{ items: import("./types").HistoryItem[], emptyText: string }}
 */
export function historyRows(snapshot) {
  const all = snapshot.history.items;
  const active = activeNow(snapshot);
  if (!active.visible) return { items: all, emptyText: historyEmptyText(snapshot.history) };
  const listed = new Set(active.rows.map((row) => row.conversationId));
  const items = all.filter((item) => !listed.has(item.id));
  const emptyText = items.length === 0 && all.length > 0 ? NO_OTHER_CONVERSATIONS : historyEmptyText(snapshot.history);
  return { items, emptyText };
}

/**
 * "1/2 running", with the full sentence for assistive technology.
 * @param {{ used?: number, limit?: number } | null | undefined} capacity
 */
export function capacityText(capacity) {
  const used = Math.max(0, Number(capacity?.used) || 0);
  const limit = Math.max(1, Number(capacity?.limit) || 1);
  return {
    text: `${used}/${limit} running`,
    label: `${used} of ${limit} Cursor sessions running`,
    full: used >= limit,
  };
}

/**
 * A live conversation other than the one on screen that waits for an answer. Its strip opens it;
 * nothing is answered from there. A saved conversation on screen also points to the focused one.
 * @param {SnapshotView | null | undefined} snapshot
 * @returns {{ conversationId: string | null, focused: boolean, label: string, title: string } | null}
 */
export function needsYouElsewhere(snapshot) {
  const live = Array.isArray(snapshot?.live) ? snapshot.live : [];
  const viewing = Boolean(snapshot?.viewing);
  const row = live.find((candidate) => candidate.status === LiveStatus.NEEDS_YOU && (viewing || !candidate.focused));
  if (row) return { conversationId: row.conversationId, focused: Boolean(row.focused), label: shortContextLabel(row.context), title: row.title };
  // Single-session snapshots, or a request not yet in `live`: the old strip, while a saved one is shown.
  if (viewing && (snapshot?.needsYou?.count ?? 0) > 0) return { conversationId: null, focused: true, label: "", title: "" };
  return null;
}

/**
 * The End session confirmation, opened focus-first (architecture §5.5). `pending` names the
 * conversation the person asked to end; the confirmation arms only once a snapshot shows that
 * conversation focused (not a saved view) with a live Cursor session, and it binds to that
 * snapshot's runtime instance and running state.
 * @param {string | null} pendingId
 * @param {EndSnapshot | null | undefined} snapshot
 * @returns {EndConfirm | null}
 */
export function armEndSession(pendingId, snapshot) {
  if (!pendingId || !snapshot || snapshot.viewing) return null;
  if (snapshot.conversation?.id !== pendingId) return null;
  const sessionId = snapshot.activeSessionId;
  if (typeof sessionId !== "string" || !sessionId) return null;
  return { conversationId: pendingId, sessionId, stopRunning: runningNow(snapshot) };
}

/**
 * Whether an armed confirmation still describes what is on screen. It closes, sending nothing,
 * when the focused conversation, its runtime instance or its idle/running state changed.
 * @param {EndConfirm | null | undefined} confirm
 * @param {EndSnapshot | null | undefined} snapshot
 */
export function endSessionStillValid(confirm, snapshot) {
  if (!confirm || !snapshot || snapshot.viewing) return false;
  return snapshot.conversation?.id === confirm.conversationId
    && snapshot.activeSessionId === confirm.sessionId
    && runningNow(snapshot) === confirm.stopRunning;
}

/**
 * The sentence the confirmation shows, from main's snapshot only.
 * @param {EndConfirm | null | undefined} confirm
 * @param {SnapshotView | null | undefined} snapshot
 */
export function endSessionText(confirm, snapshot) {
  const title = snapshot?.conversation?.title || "This conversation";
  const context = shortContextLabel(snapshot?.context);
  const where = context ? `${title} · ${context}` : title;
  return confirm?.stopRunning
    ? `${where} is working. Stop the reply and end this Cursor session? Local History is kept.`
    : `End the Cursor session for ${where}? Local History is kept.`;
}

/**
 * A reply is running or the session is still starting: ending it stops something.
 * @param {EndSnapshot} snapshot
 */
function runningNow(snapshot) {
  const { running, settingUp } = composerState(snapshot, "");
  return running || settingUp;
}
