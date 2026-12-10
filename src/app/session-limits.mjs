/**
 * How many Cursor sessions may be live at once, and what a refused start says.
 * `SessionManager` enforces the limit; the app picks it.
 */

/**
 * The default when no limit is passed: the single-session compatibility mode. The controller's
 * limit-1 branches and their tests still use it (architecture §5.4).
 */
export const MAX_LIVE_SESSIONS = 1;

/** The limit the desktop app runs with: two concurrent sessions, each in its own folder. */
export const SHIPPED_MAX_LIVE_SESSIONS = 2;

/**
 * Whether more than one session may be live. Otherwise the single-session rules apply.
 * @param {number | null | undefined} limit a missing limit is the compatibility default
 */
export function allowsSeveral(limit) {
  return (limit ?? MAX_LIVE_SESSIONS) > MAX_LIVE_SESSIONS;
}

export const CAPACITY_REACHED = "One Cursor session is already open.";

/**
 * Refusal when `maxLiveSessions` is already full. Limit 1 keeps the original sentence.
 * @param {number} limit
 */
export function capacityMessage(limit) {
  if (limit <= 1) return CAPACITY_REACHED;
  return `${allRunning(limit)} End one in History (Active now) to start another.`;
}

/**
 * Refusal when Continue in Cursor finds every slot taken. Nothing was started or ended: the saved
 * conversation stays read-only until a slot is free.
 * @param {number} limit
 */
export function restoreCapacityMessage(limit) {
  if (limit <= 1) return CAPACITY_REACHED;
  return `${allRunning(limit)} End one in History (Active now) to continue this conversation.`;
}

/** @param {number} limit */
function allRunning(limit) {
  return `${limit} of ${limit} Cursor sessions are running.`;
}

/**
 * Whether a refused start was refused because every slot is taken by a live session, not
 * because a previous process is still stopping, the startup sweep is pending or the session is
 * already open: only then does ending one in History make room (the panel's at-capacity note).
 * @param {{ capacity?: unknown, message?: unknown } | null | undefined} error what the start threw
 * @param {number} limit the session limit the start was checked against
 */
export function refusedAtLimit(error, limit) {
  return error?.capacity === true && error.message === capacityMessage(limit);
}
