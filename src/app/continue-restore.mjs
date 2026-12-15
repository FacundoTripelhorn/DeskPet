/**
 * The part of Continue in Cursor that runs under the session manager's lifecycle lock: start the
 * restore's own runtime, check login, `session/load`, and promote the record once it succeeded.
 */
import { resolve } from "node:path";
import { mapAuth } from "./auth-status.mjs";
import { RESUME_FAILED, RESUME_UNSUPPORTED } from "./controller-messages.mjs";
import { asFields } from "./conversation-record.mjs";
import { DIAGNOSTIC, draftConversation } from "./conversation-runtime.mjs";
import { ResumeState } from "./resume-availability.mjs";

export const RESUME_CANCELLED = "Cursor session resume was cancelled.";

/**
 * @typedef {import("./controller.mjs").DeskPetController} Controller
 * @typedef {import("./conversation-runtime.mjs").ConversationRuntime} ConversationRuntime
 * @typedef {import("./conversation-runtime.mjs").RuntimeAdapter} RuntimeAdapter
 * @typedef {import("./session-manager.mjs").ManagedRuntime} ManagedRuntime
 * @typedef {{ promise: Promise<unknown> | null }} Attempt
 * @typedef {{
 *   id: string,
 *   token: number,
 *   viewToken: number,
 *   cwd: string,
 *   providerSessionId: string,
 *   attempt: Attempt | null,
 * }} Restore
 */

/*
 * The session manager declares only the narrow shapes it reads of a runtime and its adapter;
 * the controller holds the app's own classes. These two convert between the views of one object.
 */
/** @param {ConversationRuntime} runtime @returns {ManagedRuntime} */
function asManaged(runtime) {
  return /** @type {ManagedRuntime} */ (/** @type {unknown} */ (runtime));
}

/** @param {ManagedRuntime} runtime @returns {ConversationRuntime} */
export function asApp(runtime) {
  return /** @type {ConversationRuntime} */ (/** @type {unknown} */ (runtime));
}

/** @param {string} message @param {{ statusError?: boolean }} [fields] */
export function failure(message, fields = {}) {
  return Object.assign(new Error(message), fields);
}

/**
 * Throw if this attempt was abandoned, DeskPet is closing, or the restore lost its adapter.
 * @param {Controller} controller
 * @param {number} token
 * @param {{ runtime: ConversationRuntime, adapter: RuntimeAdapter } | null} [bound]
 */
function assertCurrent(controller, token, bound = null) {
  if (token !== controller.resumeToken || controller.closed) throw failure(RESUME_CANCELLED);
  if (bound && bound.runtime.adapter !== bound.adapter) throw failure(RESUME_CANCELLED);
}

/**
 * Under the manager's lifecycle lock: start the restore runtime, load the session and promote it.
 * Never promoted: this attempt's own process is stopped before the lock lets a retry in.
 * @param {Controller} controller
 * @param {Restore} restore
 */
export async function restoreInLock(controller, restore) {
  /** @type {ConversationRuntime | null} */
  let restoring = null;
  try {
    await readyToRestore(controller, restore);
    restoring = controller.createRuntime({ ...draftConversation(), id: restore.id });
    controller.restoreRuntime = restoring;
    const attached = controller.manager.attach(asManaged(restoring), restore.cwd, { restoring: true, providerSessionId: restore.providerSessionId });
    const adapter = /** @type {RuntimeAdapter} */ (/** @type {unknown} */ (attached));
    const bound = { runtime: restoring, adapter };
    await authenticate(controller, restore, adapter);
    assertCurrent(controller, restore.token, bound);
    await loadSession(controller, restore, bound);
    await promote(controller, restore, bound);
  } catch (error) {
    if (restoring && controller.runtime !== restoring) {
      if (controller.restoreRuntime === restoring) controller.restoreRuntime = null;
      await controller.manager.release(asManaged(restoring));
    }
    throw error;
  }
}

/**
 * Nothing of an earlier run may still hold the session, the person is still on this
 * conversation, and the Cursor CLI is there.
 * @param {Controller} controller
 * @param {Restore} restore
 */
async function readyToRestore(controller, restore) {
  assertCurrent(controller, restore.token);
  // Never `session/load` while a process of an earlier run may still hold the session.
  await controller.manager.retryRecovery();
  assertCurrent(controller, restore.token);
  const blocked = controller.processOwnership?.blockedReason?.() ?? null;
  if (blocked) throw new Error(blocked);
  if (controller.viewToken !== restore.viewToken && controller.viewing?.id !== restore.id) throw failure(RESUME_CANCELLED);
  controller.cli = controller.readCli();
  if (!controller.cli.available) {
    controller.setAuthNow(controller.cliMissingAuth());
    throw failure(controller.cli.detail, { statusError: true });
  }
  if (controller.manager.unresolved.size > 0) await controller.manager.retryUnresolved();
}

/**
 * Check, or check again, that the Cursor CLI is logged in.
 * @param {Controller} controller
 * @param {Restore} restore
 * @param {RuntimeAdapter} adapter
 */
async function authenticate(controller, restore, adapter) {
  const seq = ++controller.authSeq;
  assertCurrent(controller, restore.token);
  const recheck = (controller.auth.checked && !controller.auth.authenticated) || adapter.auth?.authenticated !== true;
  let status;
  try {
    status = recheck ? await adapter.recheckAuth() : await adapter.getAuthStatus();
  } catch (error) {
    throw controller.connectionFailure(error);
  }
  const auth = mapAuth(status);
  controller.applyAuth(seq, auth);
  if (!auth.authenticated) throw failure(auth.reason || DIAGNOSTIC.notLoggedIn, { statusError: true });
}

/**
 * `session/load` with the saved provider session. Abandon during authenticate cannot cancel a
 * reservation yet, so the caller checked again before this.
 * @param {Controller} controller
 * @param {Restore} restore
 * @param {{ runtime: ConversationRuntime, adapter: RuntimeAdapter }} bound
 */
async function loadSession(controller, restore, bound) {
  const { adapter } = bound;
  if (adapter.capabilities.resume !== true) {
    controller.resume = { conversationId: restore.id, state: ResumeState.UNAVAILABLE, reason: RESUME_UNSUPPORTED };
    throw new Error(RESUME_UNSUPPORTED);
  }
  try {
    await adapter.resumeSession({ cwd: restore.cwd, sessionId: restore.providerSessionId });
  } catch (error) {
    if (asFields(error)?.transportError === true && !controller.closed) throw controller.connectionFailure(error);
    throw error;
  }
  assertCurrent(controller, restore.token, bound);
  if (adapter.sessionId !== restore.providerSessionId) throw new Error(RESUME_FAILED);
}

/**
 * Only after a successful load: promote the saved conversation to a writable live one. Mark as
 * read or rename still writing must finish first, or this would save stale fields again. The wait
 * is interruptible: abandon must not leave the lifecycle lock stuck on a stalled History write.
 * @param {Controller} controller
 * @param {Restore} restore
 * @param {{ runtime: ConversationRuntime, adapter: RuntimeAdapter }} bound
 */
async function promote(controller, restore, bound) {
  const { id, providerSessionId } = restore;
  const { runtime: restoring, adapter } = bound;
  await controller.awaitHistoryWrites(id, { token: restore.token });
  const fresh = await controller.store?.read(id);
  // History may have navigated away, shut down, or removed this conversation during the read.
  assertCurrent(controller, restore.token, bound);
  // Cursor may have exited while the transcript read was pending: do not promote a dead session.
  if (adapter.disconnected || adapter.disposed || adapter.connection?.dead) throw controller.connectionFailure(new Error("agent acp exited"));
  if (adapter.sessionId !== providerSessionId) throw new Error(RESUME_FAILED);
  // The local copy was removed while session/load ran: never revive it from memory.
  if (!fresh) throw failure(RESUME_CANCELLED);
  // Focus follows only if the person is still on this conversation.
  const follow = controller.viewing?.id === id || controller.runtime.conversation.id === id;
  // session/load already used the saved cwd. Focusing the restored runtime does not rewrite the
  // draft folder, and the runtime keeps the cwd it recorded.
  restoring.promoteFromRecord(fresh, { providerSessionId, cwd: resolve(/** @type {string} */ (fresh.context.cwd)) });
  controller.restoreRuntime = null;
  if (follow) focusRestored(controller, restoring, id);
  controller.resume = null;
  void controller.markHelpSeen();
  restoring.persist(true);
  controller.publish();
}

/**
 * Show the restored conversation in place of its saved view.
 * @param {Controller} controller
 * @param {ConversationRuntime} restoring
 * @param {string} id
 */
function focusRestored(controller, restoring, id) {
  controller.runtime = restoring;
  controller.clearSpeechPreview();
  // Invalidate in-flight History selections so a late store.read cannot reinstall a read-only
  // view of the conversation that just became the live one.
  controller.viewToken += 1;
  controller.viewing = null;
  controller.store?.setSelected(id);
  // Viewing the saved row cleared the panel epoch. The restored chat is on screen now.
  controller.notePanelShown();
}
