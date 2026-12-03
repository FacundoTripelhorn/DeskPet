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
  return `${limit} of ${limit} Cursor sessions are running. End one in History (Active now) to start another.`;
}
