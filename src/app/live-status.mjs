/**
 * The status word of a live conversation (`docs/design.md`, "Session lifecycle"): derived from its runtime, never
 * stored. Pure, with no Node or Electron access, so the panel and the pet window use the same
 * names as the main process that produces them.
 */

/** Every status a live conversation can show. */
export const LiveStatus = Object.freeze({
  STARTING: "starting",
  RESTORING: "restoring",
  WORKING: "working",
  NEEDS_YOU: "needs-you",
  COMPLETED: "completed",
  READY: "ready",
  FAILED: "failed",
  /** The first start failed after focus moved on: no session, slot or process; it can be retried. */
  START_FAILED: "start-failed",
  DISCONNECTED: "disconnected",
  ENDING: "ending",
});

/**
 * One of the status words in `LiveStatus`: the type of a live row's status on both sides.
 * @typedef {(typeof LiveStatus)[keyof typeof LiveStatus]} LiveStatusValue
 */

/**
 * @typedef {{
 *   lifecycle?: string,
 *   phase?: string,
 *   waitingApprovals?: () => number,
 *   adapter?: { busy?: boolean } | null,
 *   unread?: { size: number },
 * }} RuntimeLike
 */

/**
 * User-facing status of one runtime.
 * @param {RuntimeLike | null | undefined} runtime
 * @returns {LiveStatusValue}
 */
export function runtimeRowStatus(runtime) {
  const life = runtime?.lifecycle;
  if (life === "reserved" || life === "connecting" || life === "starting") return LiveStatus.STARTING;
  if (life === "restoring") return LiveStatus.RESTORING;
  if (life === "ending") return LiveStatus.ENDING;
  if (life === "disconnected") return LiveStatus.DISCONNECTED;
  if (typeof runtime?.waitingApprovals === "function" && runtime.waitingApprovals() > 0) return LiveStatus.NEEDS_YOU;
  if (runtime?.phase === "working" || runtime?.phase === "stalled" || runtime?.adapter?.busy) return LiveStatus.WORKING;
  if (runtime?.phase === "error") return LiveStatus.FAILED;
  if ((runtime?.unread?.size ?? 0) > 0) return LiveStatus.COMPLETED;
  return LiveStatus.READY;
}
