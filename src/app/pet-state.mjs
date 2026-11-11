/**
 * Maps normalized session events to Dinosaurio and the panel.
 * These functions are pure: no timers and no provider messages.
 */

export const PET_ANIMATIONS = ["idle", "working", "waiting", "completed", "error"];

/**
 * @param {string | undefined} current
 * @param {Record<string, any> | null | undefined} event
 */
export function petAnimationForEvent(current, event) {
  switch (event?.type) {
    case "run_started":
      return "working";
    case "assistant_delta":
    case "tool_started":
    case "tool_updated":
      return current === "waiting" ? "waiting" : "working";
    case "permission_requested":
      return "waiting";
    case "permission_decided":
      // Another request can still be waiting for the person (Issue #19).
      return event.pending > 0 ? "waiting" : "working";
    case "run_completed":
      return "completed";
    case "run_cancelled":
      return "idle";
    case "run_stalled":
      return "error";
    case "run_resumed":
      return "working";
    case "run_failed":
    case "provider_disconnected":
      return "error";
    default:
      return current === undefined ? "idle" : current;
  }
}

/**
 * @param {string | undefined} current
 * @param {Record<string, any> | null | undefined} event
 */
export function panelPhaseForEvent(current, event) {
  switch (event?.type) {
    case "run_started":
    case "assistant_delta":
    case "tool_started":
    case "tool_updated":
    case "permission_requested":
    case "permission_decided":
      return current === "disconnected" ? "disconnected" : "working";
    case "run_completed":
      return "completed";
    case "run_cancelled":
      return "cancelled";
    case "run_stalled":
      return current === "disconnected" ? "disconnected" : "stalled";
    case "run_resumed":
      return current === "disconnected" ? "disconnected" : "working";
    case "run_failed":
      return current === "disconnected" ? "disconnected" : "error";
    case "provider_disconnected":
      return "disconnected";
    default:
      return current === undefined ? "idle" : current;
  }
}
