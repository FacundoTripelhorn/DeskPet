/**
 * Actions a surface takes on the conversation it shows: send, Stop, remove a queued message, End
 * session and dismissing a start that failed. Each names the conversation; one that is not the
 * conversation on screen is refused before anything runs (`docs/design.md`, "Focus and the
 * snapshot").
 */
import { NOT_ON_SCREEN, SEND_IN_SAVED, SHUTTING_DOWN } from "./controller-messages.mjs";
import { Operation } from "./controller-status.mjs";
import { ConversationStatus } from "./conversation-status.mjs";
import { unsentError } from "./conversation-runtime.mjs";
import { asManaged } from "./manager-views.mjs";
import { PanelPhase } from "./pet-state.mjs";
import { Lifecycle } from "./runtime-records.mjs";
import { PREVIOUS_STOPPING } from "./session-manager.mjs";
import { Surface } from "./surface.mjs";

/** How long End session waits for a stopped turn to settle before it marks it interrupted. */
const END_SETTLE_MS = 5_000;
const END_POLL_MS = 20;
/** Cancelling with no session: the adapter's own reason text, which nobody is shown. */
const NO_REASON = "";
/** @type {Set<string>} */
const RUNNING_PHASES = new Set([PanelPhase.WORKING, PanelPhase.STALLED]);
/** @type {Set<string>} */
const SETTING_UP = new Set([Lifecycle.CONNECTING, Lifecycle.RESTORING]);

/**
 * @typedef {import("./controller.mjs").DeskPetController} Controller
 * @typedef {import("./conversation-runtime.mjs").ConversationRuntime} ConversationRuntime
 */

/**
 * The conversation a surface is showing, resolved only when `conversationId` is that one.
 * @param {Controller} controller
 * @param {string} surface
 * @param {{ conversationId: string, unsent?: boolean }} target
 * @returns {ConversationRuntime}
 */
export function runtimeForAction(controller, surface, { conversationId, unsent = false }) {
  const mismatch = controller.shownConversation(surface) !== conversationId
    || controller.runtime.conversation.id !== conversationId;
  if (mismatch) throw unsent ? unsentError(NOT_ON_SCREEN) : new Error(NOT_ON_SCREEN);
  return controller.runtime;
}

/**
 * Send to the conversation a surface shows; never while the panel shows a saved one.
 * @param {Controller} controller
 * @param {string} surface
 * @param {{ conversationId: string, text: unknown }} message
 */
export function sendPromptTo(controller, surface, { conversationId, text }) {
  runtimeForAction(controller, surface, { conversationId, unsent: true });
  if (surface === Surface.PANEL && controller.viewing) throw unsentError(SEND_IN_SAVED);
  // `sendPrompt` reads the focused runtime, which the check above just proved is this conversation.
  return controller.sendPrompt(text);
}

/**
 * Run one change on the shown conversation's runtime, then publish.
 * @param {Controller} controller
 * @param {string} surface
 * @param {{ conversationId: string, change: (runtime: ConversationRuntime) => void }} action
 */
export function actOnShown(controller, surface, { conversationId, change }) {
  if (controller.closed) throw new Error(SHUTTING_DOWN);
  change(runtimeForAction(controller, surface, { conversationId }));
  controller.publish();
  return controller.snapshot();
}

/**
 * Whether a turn, a start or a restore is still running in this runtime.
 * @param {ConversationRuntime} runtime
 */
function isRunning(runtime) {
  return RUNNING_PHASES.has(runtime.phase)
    || SETTING_UP.has(runtime.lifecycle)
    || Boolean(runtime.adapter?.busy)
    || Boolean(runtime.adapter?.sessionReservation)
    || Boolean(runtime.sessionInit);
}

/**
 * Stop what runs and wait, at most `END_SETTLE_MS`, for the turn to settle.
 * @param {Controller} controller
 * @param {ConversationRuntime} runtime
 */
async function stopRunning(controller, runtime) {
  try {
    if (runtime.activeSession()) runtime.cancel();
    else runtime.adapter?.cancel(NO_REASON);
  } catch (error) {
    // The process may already be gone; disposal still runs and the turn is marked below.
    controller.noteFailure(Operation.END_SESSION, error);
  }
  const deadline = Date.now() + END_SETTLE_MS;
  while (runtime.turnInFlight() && Date.now() < deadline) {
    await new Promise((resolveWait) => {
      setTimeout(resolveWait, END_POLL_MS);
    });
  }
}

/**
 * End the shown conversation's exact runtime instance. A stale session id, or a confirmation
 * that did not mention a running turn, never stops anything.
 * @param {Controller} controller
 * @param {{ conversationId: string, sessionId: string, stopRunning?: boolean }} request
 */
export async function endSession(controller, { conversationId, sessionId, stopRunning: confirmed }) {
  if (controller.closed) throw new Error(SHUTTING_DOWN);
  const runtime = runtimeForAction(controller, Surface.PANEL, { conversationId });
  if ((!runtime.adapter && runtime.sessions.length === 0) || sessionId !== runtime.runtimeId) throw new Error(NOT_ON_SCREEN);
  const running = isRunning(runtime);
  if (running && confirmed !== true) throw new Error(NOT_ON_SCREEN);
  runtime.lifecycle = Lifecycle.ENDING;
  if (running) await stopRunning(controller, runtime);
  const settled = !runtime.turnInFlight();
  if (!settled) runtime.markInterrupted();
  if (runtime.conversation.status === ConversationStatus.ACTIVE) {
    runtime.conversation.status = settled ? ConversationStatus.ENDED : ConversationStatus.INTERRUPTED;
    runtime.touch();
  }
  runtime.endConversation();
  for (const session of runtime.sessions) session.active = false;
  await controller.manager.release(asManaged(runtime));
  controller.disconnectedRuntimes = controller.disconnectedRuntimes.filter((candidate) => candidate !== runtime);
  controller.publish();
  return controller.snapshot();
}

/**
 * Dismiss the Couldn't start conversation the panel shows, without retrying it, focus-first like
 * End session. It holds nothing, so nothing is ended, cancelled or released; one still being
 * stopped is refused.
 * @param {Controller} controller
 * @param {string} conversationId the conversation the panel shows, never a background row
 */
export function dismissFailedStart(controller, conversationId) {
  if (controller.closed) throw new Error(SHUTTING_DOWN);
  const runtime = runtimeForAction(controller, Surface.PANEL, { conversationId });
  if (controller.viewing || runtime.sessionInit || !controller.failedStarts.get(conversationId)) throw new Error(NOT_ON_SCREEN);
  if (runtime.adapter || controller.manager.runtimes.has(conversationId)) throw new Error(PREVIOUS_STOPPING);
  controller.failedStarts.remove(conversationId);
  controller.focusDraft();
  controller.publish();
  return controller.snapshot();
}
