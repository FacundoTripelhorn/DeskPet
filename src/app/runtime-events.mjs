/**
 * How one live conversation follows its Cursor adapter's normalized events: the reply being
 * written, tools, permissions, the queue, the end of a turn, and a disconnect.
 */
import { ProviderEvent } from "../providers/cursor/adapter.mjs";
import { isReadableReply } from "./conversation-record.mjs";
import { activityLabel } from "./messages.mjs";
import { panelPhaseForEvent, petAnimationForEvent } from "./pet-state.mjs";
import { noteDecision, noteRequest } from "./runtime-approvals.mjs";
import { DIAGNOSTIC, stopReasonText } from "./runtime-diagnostics.mjs";
import { appendAssistantDelta, beginAssistant, finishAssistant, markWaitingUnsent, oldestQueued, upsertTool } from "./runtime-messages.mjs";
import { QUEUED_NOTE } from "./runtime-prompts.mjs";
import { noteUnread } from "./runtime-reads.mjs";
import { Lifecycle } from "./runtime-records.mjs";

/** Event types the adapter maps from `session/update` and the turn queue emits. */
const StreamEvent = Object.freeze({
  ASSISTANT_DELTA: "assistant_delta",
  TOOL_STARTED: "tool_started",
  TOOL_UPDATED: "tool_updated",
  HISTORY_REPLAY: "history_replay",
  INSTRUCTION_QUEUED: "instruction_queued",
  INSTRUCTION_DISCARDED: "instruction_discarded",
});

/** Load-time events of a restore that has not been promoted yet; they must not drive turn UI. */
/** @type {Set<string>} */
const RESTORE_NOISE = new Set([
  StreamEvent.ASSISTANT_DELTA,
  ProviderEvent.RUN_STARTED,
  ProviderEvent.RUN_COMPLETED,
  ProviderEvent.RUN_FAILED,
  StreamEvent.TOOL_STARTED,
  StreamEvent.TOOL_UPDATED,
  ProviderEvent.PERMISSION_REQUESTED,
  ProviderEvent.PERMISSION_DECIDED,
]);

/** Streamed text and tool updates are not in a background snapshot (`docs/design.md`, "Focus and the snapshot"). */
/** @type {Set<string>} */
const NOT_IN_BACKGROUND = new Set([StreamEvent.ASSISTANT_DELTA, StreamEvent.TOOL_STARTED, StreamEvent.TOOL_UPDATED]);

const CANCELLED = "cancelled";

/**
 * @typedef {import("./conversation-runtime.mjs").ConversationRuntime} Runtime
 * @typedef {import("./conversation-runtime.mjs").RuntimeAdapter} RuntimeAdapter
 * @typedef {{ type: string, sessionId?: unknown, [field: string]: unknown }} RuntimeEvent
 * @typedef {{ source: RuntimeAdapter | null, wasInFlight: boolean }} EventContext
 * @typedef {(runtime: Runtime, event: RuntimeEvent, context: EventContext) => void} EventHandler
 */

/**
 * The turn ended without a failure to show: the reply is closed and the error is cleared.
 * @param {Runtime} runtime
 * @param {string} status
 */
function endTurn(runtime, status) {
  const finished = finishAssistant(runtime, status);
  runtime.activity = null;
  runtime.error = null;
  runtime.statusError = false;
  return finished;
}

/** @param {Runtime} runtime */
function saveNow(runtime) {
  runtime.touch();
  runtime.persist(true);
}

/** @type {Record<string, EventHandler>} */
const HANDLERS = {
  [StreamEvent.ASSISTANT_DELTA](runtime, event) {
    if (typeof event.text !== "string" || !event.text) return;
    appendAssistantDelta(runtime, event.text);
    runtime.touch();
    runtime.persist(false);
  },
  [StreamEvent.TOOL_STARTED]: onTool,
  [StreamEvent.TOOL_UPDATED]: onTool,
  [ProviderEvent.PERMISSION_REQUESTED](runtime, event, { source }) {
    noteRequest(runtime, event, source);
  },
  [ProviderEvent.PERMISSION_DECIDED](runtime, event) {
    noteDecision(runtime, event);
  },
  [ProviderEvent.RUN_STARTED](runtime) {
    runtime.tools = [];
    runtime.activity = null;
    // Queued instructions go out in order, so this turn belongs to the oldest one.
    const sent = oldestQueued(runtime);
    if (sent) sent.status = "complete";
    beginAssistant(runtime);
    runtime.queued = runtime.queue?.pending.length ?? 0;
    if (runtime.queued === 0) runtime.queueNote = null;
    runtime.error = null;
    runtime.statusError = false;
    runtime.touch();
    runtime.persist(false);
  },
  [StreamEvent.INSTRUCTION_QUEUED](runtime, event) {
    runtime.queued = Number(event.position) || runtime.queued;
    runtime.queueNote = QUEUED_NOTE;
  },
  [StreamEvent.INSTRUCTION_DISCARDED](runtime, event) {
    runtime.queued = 0;
    runtime.queueNote = event.reason === CANCELLED
      ? "The queued prompt was discarded because the turn was cancelled."
      : "The queued prompt was discarded because the turn did not finish normally.";
    const dropped = oldestQueued(runtime);
    if (dropped) dropped.status = "unsent";
    saveNow(runtime);
  },
  [ProviderEvent.RUN_STALLED](runtime) {
    runtime.activity = null;
    runtime.noteRunError(DIAGNOSTIC.stalled);
  },
  [ProviderEvent.RUN_RESUMED](runtime) {
    runtime.error = null;
    runtime.statusError = false;
  },
  [ProviderEvent.RUN_COMPLETED](runtime) {
    const finished = endTurn(runtime, "complete");
    // The one place a reply becomes unread. Partial text never does, and a repeated
    // completion without a streaming reply finishes nothing, so it adds nothing.
    if (finished && isReadableReply(finished)) noteUnread(runtime, finished.id);
    if (finished) runtime.hooks.armPreview(finished);
    saveNow(runtime);
  },
  [ProviderEvent.RUN_CANCELLED](runtime) {
    endTurn(runtime, CANCELLED);
    saveNow(runtime);
  },
  [ProviderEvent.RUN_FAILED](runtime, event) {
    finishAssistant(runtime, "error");
    runtime.activity = null;
    runtime.noteRunError(stopReasonText(event.stopReason));
    saveNow(runtime);
  },
  [ProviderEvent.PROVIDER_DISCONNECTED]: onDisconnected,
};

/** @type {EventHandler} */
function onTool(runtime, event) {
  upsertTool(runtime, event);
  runtime.activity = activityLabel(event);
  runtime.persist(false);
}

/** @type {EventHandler} */
function onDisconnected(runtime, _event, { wasInFlight }) {
  finishAssistant(runtime, "error");
  runtime.activity = null;
  for (const session of runtime.sessions) session.active = false;
  if (runtime.lifecycle === Lifecycle.LIVE) runtime.lifecycle = Lifecycle.DISCONNECTED;
  runtime.noteRunError(DIAGNOSTIC.disconnected);
  runtime.queued = 0;
  if (!runtime.hooks.isClosed() && runtime.conversation.status === "active") {
    markWaitingUnsent(runtime);
    runtime.conversation.status = wasInFlight ? "interrupted" : "ended";
    saveNow(runtime);
  }
  runtime.hooks.onDisconnected(runtime);
}

/**
 * Whether an event is for this conversation at all, and may change it now.
 * @param {Runtime} runtime
 * @param {RuntimeEvent} event
 * @param {RuntimeAdapter | null} source
 */
function concernsRuntime(runtime, event, source) {
  // Stale callbacks from a disposed or replaced adapter must not mutate this conversation.
  if (source !== runtime.adapter) return false;
  // Defense in depth: an event that names a different provider session is not this conversation.
  const providerId = runtime.conversation.providerSessionId;
  if (providerId && event.sessionId && event.sessionId !== providerId) return false;
  // Before a conversation has a session there is nothing to disconnect from. Whatever was
  // waiting on Cursor (the first message or a restore) reports its own failure, and the next
  // attempt starts a fresh handshake.
  if (event.type === ProviderEvent.PROVIDER_DISCONNECTED && runtime.sessions.length === 0) return false;
  // An unpromoted restore: load-time noise must not drive turn UI.
  return !(runtime.lifecycle === Lifecycle.RESTORING && RESTORE_NOISE.has(event.type));
}

/**
 * Apply one adapter event to this conversation and tell the controller.
 * @param {Runtime} runtime
 * @param {RuntimeEvent | null | undefined} event
 * @param {RuntimeAdapter | null} source
 */
export function applyEvent(runtime, event, source) {
  const shaped = event ?? { type: "" };
  if (!concernsRuntime(runtime, shaped, source)) return;
  // Provider replay during session/load must not append bubbles, mark unread, or look like a turn.
  if (shaped.type === StreamEvent.HISTORY_REPLAY) {
    runtime.hooks.publish();
    return;
  }
  const wasInFlight = runtime.turnInFlight();
  runtime.pet = petAnimationForEvent(runtime.pet, shaped);
  runtime.phase = panelPhaseForEvent(runtime.phase, shaped);
  if (Object.hasOwn(HANDLERS, shaped.type)) HANDLERS[shaped.type](runtime, shaped, { source, wasInFlight });
  runtime.hooks.publish({ visible: !NOT_IN_BACKGROUND.has(shaped.type), runtime });
}
