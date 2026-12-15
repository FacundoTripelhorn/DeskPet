/**
 * Continue in Cursor: restore a saved conversation with Cursor's `session/load`, in a runtime and
 * process of its own, and show it only once the load succeeded. Local History alone never implies
 * provider continuity, and a failed load never falls back to `session/new`.
 */
import { resolve } from "node:path";
import { ContextKind } from "./context-kind.mjs";
import {
  RESUME_FAILED, RESUME_IN_PROGRESS, RESUME_MISSING_FOLDER, RESUME_UNSUPPORTED, SHUTTING_DOWN,
} from "./controller-messages.mjs";
import { asFields } from "./conversation-record.mjs";
import { fromProvider } from "./conversation-runtime.mjs";
import { restoreInLock } from "./continue-restore.mjs";
import { asApp } from "./manager-views.mjs";
import { ensureGeneralChatDirectory } from "./general-chat.mjs";
import { RECOVERY_PENDING, RECOVERY_UNCONFIRMED } from "./process-ownership.mjs";
import { ResumeState, directoryUsable, resumeAvailability } from "./resume-availability.mjs";
import { sanitizeUserText } from "./text.mjs";

const NOT_IN_HISTORY = "That conversation is no longer in History.";
const NOT_READABLE = "DeskPet could not read that saved conversation.";
/** Messages of DeskPet's own that a failed Continue shows as they are. */
const SHOWN_AS_IS = new Set([RESUME_UNSUPPORTED, RESUME_MISSING_FOLDER, RECOVERY_UNCONFIRMED, RECOVERY_PENDING]);
/** These leave Continue unavailable for the record; anything else can be retried. */
const NOT_RETRYABLE = new Set([RESUME_UNSUPPORTED, RESUME_MISSING_FOLDER]);
const RESUME_FAILURE = "session resume";

/**
 * @typedef {import("./controller.mjs").DeskPetController} Controller
 * @typedef {import("./conversation-record.mjs").Conversation} Conversation
 * @typedef {import("./continue-restore.mjs").Attempt} Attempt
 * @typedef {import("./continue-restore.mjs").Restore} Restore
 */

/**
 * Drop a pending Continue so History selection can move on. Invalidates the resume token,
 * clears Connecting/Restoring UI state, and cancels an in-flight `session/load` reservation.
 * The continue attempt stops its own restore runtime once it settles. Never promotes the
 * abandoned provider session.
 * @param {Controller} controller
 */
export function abandonResume(controller) {
  if (!controller.resume && !controller.resumeInit) return;
  controller.resumeToken += 1;
  const adapter = controller.restoreRuntime?.adapter;
  if (adapter && !adapter.disposed && adapter.sessionReservation && !adapter.sessionId) {
    try {
      adapter.cancel("");
    } catch {
      // Reservation cancel is best-effort; the attempt releases its runtime when it settles.
    }
  }
  controller.resume = null;
  controller.resumeInit = null;
  // Unblock Continue waits (e.g. stalled History writes) so the lifecycle lock is released.
  wakeResumeWaiters(controller);
}

/** @param {Controller} controller */
function wakeResumeWaiters(controller) {
  if (controller.resumeWaiters.size === 0) return;
  const waiters = [...controller.resumeWaiters];
  controller.resumeWaiters.clear();
  for (const wake of waiters) wake();
}

/**
 * Resolves when `resumeToken` no longer matches `token`, or DeskPet is closed.
 * Call `dispose()` once the wait settles for any reason so the callback cannot linger
 * after a successful History write or a timeout (abandon already removes via wake).
 * @param {Controller} controller
 * @param {number} token
 */
export function whenResumeAbandoned(controller, token) {
  /** @type {(() => void) | null} */
  let wake = null;
  const promise = new Promise((resolveWait) => {
    if (token !== controller.resumeToken || controller.closed) {
      resolveWait(undefined);
      return;
    }
    const own = () => {
      controller.resumeWaiters.delete(own);
      wake = null;
      resolveWait(undefined);
    };
    wake = own;
    controller.resumeWaiters.add(own);
  });
  return {
    promise,
    dispose: () => {
      if (!wake) return;
      controller.resumeWaiters.delete(wake);
      wake = null;
    },
  };
}

/**
 * Continue a saved conversation. A second call for the same one joins the first.
 * @param {Controller} controller
 * @param {string} id
 */
export function continueConversation(controller, id) {
  if (controller.closed) throw new Error(SHUTTING_DOWN);
  if (controller.resumeInit && controller.resume?.conversationId === id) return controller.resumeInit;
  if (controller.resumeInit) throw new Error(RESUME_IN_PROGRESS);
  // The restore takes a free slot of its own; a reply in the focused conversation keeps running.
  // Box so the attempt can recognize *itself* after abandon+retry replaces resumeInit.
  /** @type {Attempt} */
  const attempt = { promise: null };
  const pending = runContinue(controller, id, attempt).finally(() => {
    if (controller.resumeInit === pending) controller.resumeInit = null;
  });
  attempt.promise = pending;
  controller.resumeInit = pending;
  return pending;
}

/**
 * The conversation already has a live session: focus it instead of restoring it again.
 * @param {Controller} controller
 * @param {string} id
 */
function focusIfLive(controller, id) {
  const existing = [...controller.manager.runtimes.values()].map(asApp).find((runtime) => runtime.conversation.id === id && runtime.activeSession());
  if (existing) {
    controller.runtime = existing;
    controller.viewing = null;
    controller.resume = null;
    controller.notePanelShown();
    controller.publish();
    return true;
  }
  if (id !== controller.runtime.conversation.id || !controller.runtime.activeSession()) return false;
  controller.closeViewing();
  controller.resume = null;
  controller.publish();
  return true;
}

/**
 * Read the saved record to restore and show it. Null once abandoned.
 * @param {Controller} controller
 * @param {string} id
 * @param {number} token
 * @returns {Promise<Conversation | null>}
 */
async function readToRestore(controller, id, token) {
  const store = controller.store;
  if (!store) throw new Error(NOT_IN_HISTORY);
  const record = await store.read(id);
  if (token !== controller.resumeToken || controller.closed) return null;
  if (!record) throw new Error(NOT_READABLE);
  controller.viewing = record;
  store.setSelected(id);
  controller.notePanelShown();
  return record;
}

/**
 * Mark Continue unavailable for `id` and throw why.
 * @param {Controller} controller
 * @param {string} id
 * @param {string} reason
 * @returns {never}
 */
function refuseContinue(controller, id, reason) {
  controller.resume = { conversationId: id, state: ResumeState.UNAVAILABLE, reason };
  controller.publish();
  throw new Error(reason);
}

/**
 * The folder `session/load` runs in: the record's own, which must still be usable.
 * @param {Controller} controller
 * @param {Conversation} record
 */
function restoreFolder(controller, record) {
  const eligibility = resumeAvailability(record);
  if (!eligibility.available) refuseContinue(controller, record.id, eligibility.reason ?? RESUME_FAILED);
  const cwd = resolve(/** @type {string} */ (record.context.cwd));
  if (record.context.kind === ContextKind.PROJECT && !directoryUsable(cwd)) refuseContinue(controller, record.id, RESUME_MISSING_FOLDER);
  if (record.context.kind === ContextKind.GENERAL) {
    try {
      ensureGeneralChatDirectory(cwd);
    } catch {
      // The general chat folder could not be made again: Continue cannot run there.
      refuseContinue(controller, record.id, RESUME_MISSING_FOLDER);
    }
  }
  return cwd;
}

/**
 * The restore runs in its own runtime with its own Cursor process, in a free slot, and leaves
 * every other conversation be. The restored runtime is shown only after `session/load`
 * succeeded and the saved record was read again; an attempt that fails or is abandoned stops
 * its own runtime before the lifecycle lock is released, so a retry always starts from a free slot.
 * @param {Controller} controller
 * @param {string} id
 * @param {Attempt | null} attempt
 */
async function runContinue(controller, id, attempt) {
  if (!controller.store?.has(id)) throw new Error(NOT_IN_HISTORY);
  if (focusIfLive(controller, id)) return controller.snapshot();
  const token = ++controller.resumeToken;
  const viewToken = controller.viewToken;
  // The record on screen is used at once, so a second Continue sees this one as in progress.
  const record = controller.viewing?.id === id ? controller.viewing : await readToRestore(controller, id, token);
  if (!record) return controller.snapshot();
  const cwd = restoreFolder(controller, record);
  /** @type {Restore} */
  const restore = { id, token, viewToken, cwd, providerSessionId: /** @type {string} */ (record.providerSessionId), attempt };
  controller.resume = { conversationId: id, state: ResumeState.RESUMING, reason: null };
  controller.publish();
  try {
    await controller.manager.serialize(() => restoreInLock(controller, restore));
    return controller.snapshot();
  } catch (error) {
    return continueFailed(controller, restore, error);
  }
}

/**
 * What a failed Continue says: DeskPet's own messages as they are, never Cursor's or the OS's text.
 * @param {unknown} error
 */
function failureMessage(error) {
  const fields = asFields(error);
  const message = typeof fields?.message === "string" ? fields.message : "";
  if (fields?.statusError === true || fields?.capacity === true || fields?.workspace === true) return message;
  if (SHOWN_AS_IS.has(message)) return message;
  if (fromProvider(error) || fields?.transportError === true) return RESUME_FAILED;
  return sanitizeUserText(message) || RESUME_FAILED;
}

/**
 * Selection abandoned this attempt: never promote, and do not clear a newer retry's Continue state.
 * @param {Controller} controller
 * @param {string} id
 * @param {boolean} stillMine whether this attempt is still the one in progress
 */
function abandoned(controller, id, stillMine) {
  if (controller.resume?.conversationId === id && (stillMine || !controller.resumeInit)) controller.resume = null;
  controller.publish();
  return controller.snapshot();
}

/**
 * The attempt failed or was abandoned. An abandoned one never promotes and never clears a newer
 * retry's state; a failed one keeps the local transcript on screen and says why.
 * @param {Controller} controller
 * @param {Restore} restore
 * @param {unknown} error
 */
async function continueFailed(controller, restore, error) {
  const { id, token } = restore;
  const ownAttempt = restore.attempt?.promise ?? null;
  const stillMine = Boolean(ownAttempt) && controller.resumeInit === ownAttempt;
  if (token !== controller.resumeToken) return abandoned(controller, id, stillMine);
  if (/cancelled|shutting down/i.test(String(asFields(error)?.message ?? ""))) {
    if (stillMine && controller.resume?.conversationId === id) controller.resume = null;
    controller.publish();
    throw error;
  }
  const message = failureMessage(error);
  if (!stillMine) {
    controller.publish();
    throw new Error(message);
  }
  if (asFields(error)?.statusError === true) controller.runtime.noteStatusError(message);
  else if (fromProvider(error) || asFields(error)?.transportError === true) controller.noteFailure(RESUME_FAILURE, error);
  controller.resume = { conversationId: id, state: NOT_RETRYABLE.has(message) ? ResumeState.UNAVAILABLE : ResumeState.FAILED, reason: message };
  await keepSavedView(controller, id, token);
  controller.publish();
  throw new Error(message);
}

/**
 * Keep viewing the local transcript; never invent a different provider session.
 * @param {Controller} controller
 * @param {string} id
 * @param {number} token
 */
async function keepSavedView(controller, id, token) {
  if (controller.viewing?.id === id || !controller.store?.has(id)) return;
  const kept = await controller.store.read(id).catch(() => null);
  if (kept && token === controller.resumeToken) controller.viewing = kept;
}
