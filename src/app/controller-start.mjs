/**
 * Starting a conversation's Cursor session: the slot is reserved under the session manager's
 * lock, login is checked, `session/new` runs, and a first message waits for it as `pending`.
 * A failed start keeps no process and says one of DeskPet's own messages.
 */
import { resolve } from "node:path";
import { mapAuth } from "./auth-status.mjs";
import { CONVERSATION_ENDED, SEND_IN_SAVED, SHUTTING_DOWN } from "./controller-messages.mjs";
import { asFields } from "./conversation-record.mjs";
import { MessageStatus } from "./conversation-status.mjs";
import { DIAGNOSTIC, unsentError } from "./conversation-runtime.mjs";
import { Operation } from "./controller-status.mjs";
import { startContext } from "./general-chat.mjs";
import { LiveStatus } from "./live-status.mjs";
import { Lifecycle } from "./runtime-records.mjs";
import { asAdapter, asManaged } from "./manager-views.mjs";
import { CAPACITY_REACHED } from "./session-manager.mjs";

/** The setup stage the panel shows while a start runs, named as the lifecycle and live status name it. */
export const Setup = Object.freeze({ CONNECTING: Lifecycle.CONNECTING, STARTING: LiveStatus.STARTING });
const OTHER_FOLDER = "The open Cursor session is bound to a different folder.";
const CLOSED_BEFORE_USE = "The Cursor session was closed before it could be used.";

/**
 * @typedef {import("./controller.mjs").DeskPetController} Controller
 * @typedef {import("./conversation-runtime.mjs").ConversationRuntime} ConversationRuntime
 * @typedef {import("./conversation-runtime.mjs").RuntimeAdapter} RuntimeAdapter
 * @typedef {import("./runtime-records.mjs").RuntimeSession} RuntimeSession
 * @typedef {import("./general-chat.mjs").StartContext} StartContext
 * @typedef {Error & { unsent?: boolean, statusError?: boolean, capacity?: boolean, workspace?: boolean }} StartError
 * @typedef {{ cwd: string, context: StartContext }} Start
 * @typedef {(typeof Setup)[keyof typeof Setup]} SetupStage
 */

/** @param {string} message @returns {StartError} */
function statusFailure(message) {
  return Object.assign(new Error(message), { statusError: true });
}

/**
 * Read the Cursor CLI again; when it is missing, login shows as unknown.
 * @param {Controller} controller
 * @returns {boolean} whether the CLI is there
 */
function cliReady(controller) {
  controller.cli = controller.readCli();
  if (controller.cli.available) return true;
  controller.setAuthNow(controller.cliMissingAuth());
  return false;
}

/**
 * Start a session for the focused conversation without a message.
 * @param {Controller} controller
 */
export async function createSession(controller) {
  if (controller.closed) throw new Error(SHUTTING_DOWN);
  const runtime = controller.runtime;
  if (runtime.activeSession() || runtime.adapter?.sessionId) throw new Error(CAPACITY_REACHED);
  if (runtime.sessions.length > 0) throw new Error(CONVERSATION_ENDED);
  await startSession(controller, runtime);
  return controller.snapshot();
}

/**
 * Every caller during setup shares one pending init, so concurrent first messages, a retry
 * click, or createSession cannot open a second session. The directory is captured now. The slot
 * is reserved inside the lifecycle lock, after the startup sweep and after any process that is
 * still stopping, and before auth or session/new. Two starts therefore cannot both take the last
 * slot, and a start during the sweep waits instead of failing (`docs/design.md`, "Sessions").
 * @param {Controller} controller
 * @param {ConversationRuntime} runtime
 * @returns {Promise<RuntimeSession>}
 */
export function startSession(controller, runtime) {
  if (runtime.sessionInit) return /** @type {Promise<RuntimeSession>} */ (runtime.sessionInit);
  controller.capacityRefusal.noteAttempt(runtime);
  const cwd = controller.contextDirectoryFor(runtime);
  // Visible immediately, before the lifecycle lock yields. A failed reservation clears it.
  runtime.setup = Setup.CONNECTING;
  controller.publish();
  const context = controller.startAttempts.contextOf(runtime) ?? startContext(runtime.conversation?.context, cwd, controller.projectDirectory);
  /** @type {Promise<RuntimeSession>} */
  const pending = controller.manager.serialize(() => reserveSlot(controller, runtime, { cwd, context }))
    .then(() => initSession(controller, runtime, { cwd, context }), (error) => {
      if (runtime.setup === Setup.CONNECTING) runtime.setup = null;
      controller.publish();
      throw error;
    })
    .finally(() => {
      if (runtime.sessionInit === pending) runtime.sessionInit = null;
    });
  runtime.sessionInit = pending;
  return pending;
}

/**
 * Under the lifecycle lock: attach a process for this runtime, or refuse before anything runs.
 * @param {Controller} controller
 * @param {ConversationRuntime} runtime
 * @param {Start} start
 */
async function reserveSlot(controller, runtime, { cwd, context }) {
  const manager = controller.manager;
  if (runtime.adapter || controller.closed) return;
  // A process whose stop was never confirmed still holds its slot. Retry it before
  // refusing, so the next message can take the slot once the process is actually gone.
  if (manager.unresolved.size > 0) await manager.retryUnresolved();
  if (manager.releasing.size > 0) await Promise.all([...manager.releasing.values()]);
  if (runtime.adapter || controller.closed) return;
  if (!cliReady(controller)) {
    runtime.noteStatusError(controller.cli.detail);
    throw Object.assign(unsentError(controller.cli.detail), { statusError: true });
  }
  try {
    manager.attach(asManaged(runtime), cwd);
  } catch (error) {
    throw recordStartFailure(controller, runtime, error);
  }
  controller.startAttempts.begin(runtime, context);
}

/**
 * A start that never reached init still has to show DeskPet's own message.
 * @param {Controller} controller
 * @param {ConversationRuntime} runtime
 * @param {unknown} error
 */
function recordStartFailure(controller, runtime, error) {
  const fields = asFields(error);
  const status = fields?.statusError === true;
  const known = status || fields?.capacity === true || fields?.workspace === true;
  const message = known ? String(fields?.message ?? "") : DIAGNOSTIC.sessionStart;
  noteStartError(controller, runtime, { status, message, error });
  /** @type {StartError} */
  const failure = unsentError(message);
  if (status) failure.statusError = true;
  if (fields?.capacity === true) failure.capacity = true;
  if (fields?.workspace === true) failure.workspace = true;
  controller.capacityRefusal.noteFailure(runtime, fields, controller.manager.maxLiveSessions);
  return failure;
}

/**
 * A status error is shown as the conversation's status; anything else is logged and shown as a
 * run error.
 * @param {Controller} controller
 * @param {ConversationRuntime} runtime
 * @param {{ status: boolean, message: string, error: unknown }} failed
 */
function noteStartError(controller, runtime, { status, message, error }) {
  if (status) {
    runtime.noteStatusError(message);
    return;
  }
  controller.noteFailure(Operation.SESSION_START, error);
  runtime.noteRunError(message);
}

/**
 * Under the lock: the process for `cwd` (one in another folder is stopped first), with login
 * checked again when it could have changed.
 * @param {Controller} controller
 * @param {ConversationRuntime} runtime
 * @param {string} cwd
 */
async function openAndAuthenticate(controller, runtime, cwd) {
  const seq = ++controller.authSeq;
  return controller.manager.serialize(async () => {
    let opened = runtime.adapter;
    // The process this start attached is used in its folder; one in another folder is stopped
    // first (the context changed). A process with a session never reaches here.
    if (opened && (opened.disposed || resolve(opened.cwd) !== resolve(cwd))) {
      if (runtime.hasBoundSlot()) throw new Error(OTHER_FOLDER);
      await controller.manager.release(asManaged(runtime));
      opened = null;
    }
    if (!opened) {
      // A process whose stop was never confirmed still holds its slot; try stopping it again.
      if (controller.manager.unresolved.size > 0) await controller.manager.retryUnresolved();
      opened = asAdapter(controller.manager.attach(asManaged(runtime), cwd));
    }
    // A cached failed login would never change, so read it again after `agent login`.
    const recheck = (controller.auth.checked && !controller.auth.authenticated) || opened.auth?.authenticated !== true;
    let status;
    try {
      status = recheck ? await opened.recheckAuth() : await opened.getAuthStatus();
    } catch (error) {
      throw controller.connectionFailure(error);
    }
    const auth = mapAuth(status);
    controller.applyAuth(seq, auth);
    return { adapter: opened, auth };
  });
}

/**
 * Log in if needed and run `session/new`. The runtime is live once this resolves.
 * @param {Controller} controller
 * @param {ConversationRuntime} runtime
 * @param {Start} start
 * @returns {Promise<RuntimeSession>}
 */
export async function initSession(controller, runtime, { cwd, context }) {
  runtime.setup = Setup.CONNECTING;
  controller.publish();
  try {
    if (!cliReady(controller)) throw statusFailure(controller.cli.detail);
    const { adapter, auth } = await openAndAuthenticate(controller, runtime, cwd);
    if (!auth.authenticated) throw statusFailure(auth.reason || DIAGNOSTIC.notLoggedIn);
    if (controller.closed) throw new Error(SHUTTING_DOWN);
    runtime.setup = Setup.STARTING;
    controller.publish();
    const created = await newSession(controller, adapter, cwd);
    if (controller.closed || runtime.adapter !== adapter) throw new Error(CLOSED_BEFORE_USE);
    const session = runtime.markSessionStarted({ providerSessionId: created.sessionId, cwd, context });
    runtime.setup = null;
    // A conversation that really started means the help did its job.
    void controller.markHelpSeen();
    controller.publish();
    return session;
  } catch (error) {
    throw failedStart(controller, runtime, { error, context });
  }
}

/**
 * `session/new`. Cursor exiting or not answering is a connection problem; the agent refusing
 * session/new, or a cancelled start, stays a run error.
 * @param {Controller} controller
 * @param {RuntimeAdapter} adapter
 * @param {string} cwd
 */
async function newSession(controller, adapter, cwd) {
  try {
    return await adapter.createSession({ cwd });
  } catch (error) {
    if (asFields(error)?.transportError === true && !controller.closed) throw controller.connectionFailure(error);
    throw error;
  }
}

/**
 * Record why a start failed and return the unsent error for the caller.
 * @param {Controller} controller
 * @param {ConversationRuntime} runtime
 * @param {{ error: unknown, context: StartContext }} failed what the start threw, and where it was made
 * @returns {Error}
 */
function failedStart(controller, runtime, { error, context }) {
  runtime.setup = null;
  const fields = asFields(error);
  // Status errors and capacity refusals already carry one of DeskPet's fixed messages.
  const status = fields?.statusError === true;
  const message = status || fields?.capacity === true ? String(fields?.message ?? "") : DIAGNOSTIC.sessionStart;
  noteStartError(controller, runtime, { status, message, error });
  // A failed start keeps no process: its slot and writer lock would stay taken once focus moves
  // on (`docs/design.md`, "Sessions"). A retry starts a fresh one. Never rejects.
  if (!runtime.activeSession()) {
    // Keep it reachable from Active now, or its unsent text is lost once focus moves on. A draft
    // too: New chat no longer reuses it (`focusDraft`), so it keeps its own folder.
    controller.failedStarts.add(runtime, context);
    void controller.manager.release(asManaged(runtime)).then(() => controller.publish());
  }
  controller.publish();
  return unsentError(message);
}

/**
 * Send one validated message. With no session yet, the message waits in the conversation as
 * `pending` while the session starts, then goes to Cursor exactly once. If setup fails it is
 * removed again and nothing was sent.
 * @param {Controller} controller
 * @param {unknown} text
 */
export async function sendPrompt(controller, text) {
  if (controller.closed) throw unsentError(SHUTTING_DOWN);
  if (typeof text !== "string" || !text.trim()) throw unsentError("Prompt text is empty.");
  // A saved conversation is read-only; a message must never look like it continues one.
  if (controller.viewing) throw unsentError(SEND_IN_SAVED);
  const runtime = controller.runtime;
  const session = runtime.activeSession();
  if (session && runtime.adapter?.sessionId) return controller.submitPrompt(runtime, session, text, null);
  if (runtime.sessions.length > 0) throw unsentError(CONVERSATION_ENDED);
  const pending = runtime.pushUserMessage(text, MessageStatus.PENDING);
  controller.clearSpeechPreview();
  controller.publish();
  let opened;
  try {
    opened = await startSession(controller, runtime);
  } catch (error) {
    runtime.removeMessage(pending.id);
    controller.publish();
    throw error;
  }
  return controller.submitPrompt(runtime, opened, text, pending);
}
