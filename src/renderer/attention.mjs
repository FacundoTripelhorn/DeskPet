// @ts-check
import { LiveStatus } from "../app/live-status.mjs";
import { capacityMessage } from "../app/session-limits.mjs";
import { liveStatus, multiSession } from "./active-now.mjs";
import { shortContextLabel } from "./history.mjs";

/**
 * What the panel says under its header when something needs the person outside the flow of the
 * conversation on screen (docs/interface.md 6.15): the at-capacity note, the Couldn't start note
 * with its Dismiss, and the attention strip for background conversations that stopped with a
 * problem. Derived only from the controller snapshot. Rows are named by title and folder, never
 * by their transcript, prompt or command, which the snapshot does not carry for them anyway.
 */

/**
 * @typedef {Partial<import("./types").Snapshot>} SnapshotView
 * @typedef {import("./types").LiveConversation} LiveRow
 * Conversation id → the problem status the panel already showed it with.
 * @typedef {Map<string, string>} SeenProblems
 * @typedef {{ conversationId: string | null, title: string, label: string, status: string }} AttentionRow
 * `one` names the conversation when only one needs attention; with several it is null.
 * @typedef {{ one: AttentionRow | null, count: number }} Attention
 */

/** A conversation that stopped with a problem: its turn failed, its process exited, or it never started. */
/** @type {ReadonlySet<string>} */
const PROBLEMS = new Set([LiveStatus.FAILED, LiveStatus.DISCONNECTED, LiveStatus.START_FAILED]);

/**
 * The at-capacity note, while main reports that the conversation on screen was refused a start
 * because every session slot is taken and they still all are. Its numbers come from the snapshot.
 * @param {SnapshotView | null | undefined} snapshot
 * @returns {{ text: string } | null}
 */
export function capacityNote(snapshot) {
  if (!snapshot || snapshot.capacityRefused !== true || snapshot.viewing || !multiSession(snapshot)) return null;
  const used = Number(snapshot.capacity?.used) || 0;
  const limit = Number(snapshot.capacity?.limit) || 0;
  if (used < limit) return null;
  return { text: `${used} of ${limit} Cursor sessions are running. End one in History to start this conversation.` };
}

/**
 * The error row's text beside the at-capacity note: the refusal the note explains is not
 * repeated under the composer. Any other error still shows.
 * @param {string | null} error
 * @param {SnapshotView | null | undefined} snapshot
 * @returns {string | null}
 */
export function errorBesideCapacityNote(error, snapshot) {
  if (!error || !capacityNote(snapshot)) return error;
  return error === capacityMessage(Number(snapshot?.capacity?.limit) || 0) ? null : error;
}

/**
 * The conversation on screen when it is a Couldn't start one: its first start failed and it holds
 * nothing. Only then does the panel offer Dismiss, for that conversation only.
 * @param {SnapshotView | null | undefined} snapshot
 * @returns {{ conversationId: string, title: string } | null}
 */
export function shownFailedStart(snapshot) {
  if (!snapshot || snapshot.viewing || !multiSession(snapshot)) return null;
  const id = snapshot.conversation?.id;
  const live = Array.isArray(snapshot.live) ? snapshot.live : [];
  const row = live.find((candidate) => candidate.conversationId === id && candidate.focused);
  return row?.status === LiveStatus.START_FAILED ? { conversationId: row.conversationId, title: row.title } : null;
}

/**
 * Background conversations that stopped with a problem the panel has not shown yet: Failed,
 * Disconnected or Couldn't start. The focused one counts too while a saved conversation covers it.
 * Its **Open** is `select-conversation` (null for the focused one); nothing here changes a session.
 * @param {SnapshotView | null | undefined} snapshot
 * @param {SeenProblems} seen
 * @returns {Attention | null}
 */
export function attentionElsewhere(snapshot, seen) {
  const live = Array.isArray(snapshot?.live) ? snapshot.live : [];
  const viewing = Boolean(snapshot?.viewing);
  const rows = live.filter((row) => PROBLEMS.has(row.status) && (viewing || !row.focused) && seen.get(row.conversationId) !== row.status);
  if (rows.length === 0) return null;
  const [first] = rows;
  const one = rows.length > 1 ? null : {
    conversationId: first.focused ? null : first.conversationId,
    title: first.title,
    label: shortContextLabel(first.context),
    status: liveStatus(first.status).text,
  };
  return { one, count: rows.length };
}

/**
 * Remember the problem of the conversation the open panel shows, so it is not announced again
 * once the person moves on; forget it when that conversation's status changes or it leaves
 * `live`, whatever is on screen. Presentation only: nothing is sent to main.
 * @param {SeenProblems} seen updated in place
 * @param {SnapshotView | null | undefined} snapshot
 * @param {boolean} conversationShown the conversation view is on screen: History or Settings is not covering it
 * @returns {void}
 */
export function rememberShownProblems(seen, snapshot, conversationShown) {
  const live = Array.isArray(snapshot?.live) ? snapshot.live : [];
  for (const [id, status] of seen) {
    if (!live.some((row) => row.conversationId === id && row.status === status)) seen.delete(id);
  }
  if (!conversationShown || !snapshot?.panelOpen || snapshot.viewing) return;
  const shown = live.find((row) => row.focused);
  if (shown && PROBLEMS.has(shown.status)) seen.set(shown.conversationId, shown.status);
}
