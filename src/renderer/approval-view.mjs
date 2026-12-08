// @ts-check
/**
 * How a waiting command request is shown (Issue #19). Pure functions; the components use them.
 */

import { commandSegments, visibleCharacters } from "../app/hidden-characters.mjs";

export { commandSegments, visibleCharacters };

/** Mirrors the controller's APPROVAL_ARM_MS (a test keeps them equal). The main process enforces it. */
export const APPROVAL_ARM_MS = 1_000;

/**
 * True when the command has a character `commandSegments` shows as a marker.
 * @param {string} command
 */
export function hasHiddenCharacters(command) {
  return commandSegments(command).some((segment) => segment.hidden);
}

/**
 * One short line for the Quick Bubble banner and the desktop bubble, which only point to the
 * panel: hidden characters as markers, line breaks as "⏎", shortened with "…".
 * @param {string} command
 * @param {number} [max]
 */
export function shortCommand(command, max = 48) {
  const line = commandSegments(command).map((segment) => segment.text).join("").replace(/\n/g, " ⏎ ");
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/**
 * Dinosaurio's accessible name adds this while commands wait (the "!" badge is decoration).
 * @param {number} count
 * @returns {string | null}
 */
export function needsYouDescription(count) {
  if (!Number.isFinite(count) || count < 1) return null;
  return count === 1
    ? "Cursor is waiting for you to allow or deny a command."
    : `Cursor is waiting for you to allow or deny ${Math.floor(count)} commands.`;
}

/**
 * What the pet window may say about waiting requests. `approvals` carries only the
 * focused conversation's requests; `needsYou.count` covers every conversation. A request in
 * another conversation is counted but never described: its command stays private to its own
 * conversation, which Review opens (main's reviewApprovals focuses the one that waits).
 * @param {Partial<import("./types").Snapshot> | null | undefined} snapshot tests pass partial ones
 * @returns {{ focused: import("./types").PendingApproval | null, more: number, elsewhere: number }}
 */
export function needsYouAttention(snapshot) {
  const approvals = Array.isArray(snapshot?.approvals) ? snapshot.approvals : [];
  const waiting = snapshot?.needsYou?.count;
  const count = typeof waiting === "number" && Number.isFinite(waiting) ? Math.floor(waiting) : 0;
  const elsewhere = Math.max(0, count - approvals.length);
  const focused = approvals[0] ?? null;
  return { focused, more: focused ? approvals.length - 1 + elsewhere : 0, elsewhere };
}

/**
 * Where the explanation says the command runs. Never described as a boundary.
 * @param {Pick<import("./types").Snapshot, "projectDirectory"> | null | undefined} snapshot
 */
export function approvalFolder(snapshot) {
  return snapshot?.projectDirectory || "DeskPet's General chat folder";
}

/**
 * Waiting requests of the conversation on screen, for one reply or (`null`) for none of them.
 * @param {import("./types").PendingApproval[] | null | undefined} approvals
 * @param {string | null} messageId
 * @param {ReadonlySet<string>} shownIds ids of the messages on screen
 * @returns {import("./types").PendingApproval[]}
 */
export function approvalsForMessage(approvals, messageId, shownIds) {
  const list = Array.isArray(approvals) ? approvals : [];
  if (messageId === null) return list.filter((approval) => !shownIds.has(approval.messageId));
  return list.filter((approval) => approval.messageId === messageId);
}
