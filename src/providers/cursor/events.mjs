/**
 * Normalized events for the future UI.
 * Raw ACP messages stay inside the Cursor adapter.
 */

import { sessionListAdvertised } from "./session-list.mjs";

/** @param {Record<string, any> | null | undefined} agentCapabilities */
export function capabilitiesFromAgent(agentCapabilities) {
  return {
    streaming: true,
    resume: agentCapabilities?.loadSession === true,
    /** ACP `sessionCapabilities.list` — discovery only; not Continuity and not History. */
    list: sessionListAdvertised(agentCapabilities),
    cancellation: true,
    steering: false,
    permissions: true,
    toolEvents: true,
  };
}

/**
 * @param {Record<string, any> | null | undefined} params Raw ACP `session/update` params.
 * @param {string | null | undefined} phase
 */
export function mapSessionUpdate(params, phase) {
  const update = params?.update ?? {};
  const sessionId = params?.sessionId;
  const kind = update.sessionUpdate ?? "unknown";
  const loading = phase === "load";

  if (kind === "agent_message_chunk" && update.content?.type === "text" && typeof update.content.text === "string") {
    if (loading) {
      // Replay during session/load is history, not a new turn or unread reply.
      return { type: "history_replay", sessionId, role: "assistant", text: update.content.text };
    }
    return { type: "assistant_delta", sessionId, text: update.content.text };
  }

  if (kind === "user_message_chunk" && update.content?.type === "text" && typeof update.content.text === "string") {
    if (loading) {
      return { type: "history_replay", sessionId, role: "user", text: update.content.text };
    }
    return { type: "session_update", sessionId, kind };
  }

  if (kind === "tool_call") {
    if (loading) {
      return { type: "history_replay", sessionId, role: "tool", text: "" };
    }
    return {
      type: "tool_started",
      sessionId,
      toolCallId: update.toolCallId ?? "",
      kind: update.kind ?? "",
      title: update.title ?? "",
      status: update.status ?? "",
      rawInput: update.rawInput ?? null,
    };
  }

  if (kind === "tool_call_update") {
    if (loading) {
      return { type: "history_replay", sessionId, role: "tool", text: "" };
    }
    return {
      type: "tool_updated",
      sessionId,
      toolCallId: update.toolCallId ?? "",
      status: update.status ?? "",
      title: update.title ?? "",
    };
  }

  return { type: "session_update", sessionId, kind };
}

/**
 * @param {string} state
 * @param {Record<string, any> | null | undefined} event
 */
export function applyEvent(state, event) {
  switch (event?.type) {
    case "run_started":
      return "working";
    case "permission_requested":
      return "waiting_for_permission";
    case "permission_decided":
      return event.pending > 0 ? "waiting_for_permission" : "working";
    case "run_completed":
      return "done";
    case "run_cancelled":
      return "cancelled";
    case "run_failed":
      return "error";
    case "provider_disconnected":
      return "disconnected";
    case "instruction_queued":
      return state === "idle" ? "queued" : state;
    case "instruction_discarded":
      return state;
    case "assistant_delta":
    case "tool_started":
    case "tool_updated":
      return state === "waiting_for_permission" ? state : "working";
    default:
      return state;
  }
}
