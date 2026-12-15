/**
 * The controller's runtimes: creating a conversation runtime and its Cursor adapter, which
 * runtimes are tracked, how a background one publishes, and what focus can move to. Focus is
 * presentation only: nothing here starts, cancels or ends a session.
 */
import { resolve } from "node:path";
import { CursorAdapter } from "../providers/cursor/adapter.mjs";
import { ContextKind } from "./context-kind.mjs";
import { ConversationRuntime } from "./conversation-runtime.mjs";
import { contextLabel } from "./general-chat.mjs";
import { asApp, asManaged } from "./manager-views.mjs";
import { Lifecycle } from "./runtime-records.mjs";

/** A background runtime's streamed text publishes at most this often. */
export const BACKGROUND_PUBLISH_MS = 1_000;

/**
 * @typedef {import("./controller.mjs").DeskPetController} Controller
 * @typedef {import("../providers/cursor/adapter.mjs").AdapterOptions} AdapterOptions
 * @typedef {import("./runtime-records.mjs").LiveConversation} LiveConversation
 * @typedef {{ visible?: boolean } | null | undefined} ChangeInfo
 */

/**
 * The Cursor adapter for one folder. Commands Cursor describes exactly wait for Allow once or
 * Deny; a spawn goes through process ownership when there is one.
 * @param {Controller} controller
 * @param {string} cwd
 */
export function createAdapter(controller, cwd) {
  const ownership = controller.processOwnership;
  const timers = controller.permissionTimers;
  return new CursorAdapter({
    cwd,
    spawnImpl: /** @type {AdapterOptions["spawnImpl"]} */ (controller.spawnImpl
      ?? (ownership ? (/** @type {string} */ directory) => ownership.spawn(directory) : undefined)),
    timeoutMs: controller.timeoutMs,
    interactivePermissions: true,
    ...(Number.isFinite(controller.permissionTimeoutMs) ? { permissionTimeoutMs: controller.permissionTimeoutMs } : {}),
    ...(timers ? { setTimer: timers.setTimer, clearTimer: timers.clearTimer } : {}),
  });
}

/**
 * A new conversation runtime that reports to the controller only through its hooks.
 * @param {Controller} controller
 * @param {LiveConversation | null} [conversation]
 * @returns {ConversationRuntime}
 */
export function createRuntime(controller, conversation = null) {
  /** @type {ConversationRuntime} */
  const runtime = new ConversationRuntime({
    store: controller.store,
    now: controller.now,
    conversation,
    hooks: {
      publish: (/** @type {ChangeInfo} */ info) => onRuntimeChange(controller, runtime, info),
      isClosed: () => controller.closed,
      armPreview: (/** @type {{ id: string, content?: unknown }} */ message) => controller.armSpeechPreview(message, runtime),
      clearPreview: () => {
        if (runtime === controller.runtime) controller.clearSpeechPreview();
      },
      // Nothing on screen can show a request while Dinosaurio is put away or DeskPet quits.
      shouldDenyApprovals: () => controller.petHidden || controller.closed,
      onNewRecord: (/** @type {string} */ id) => {
        if (!controller.viewing && controller.runtime?.conversation.id === id) controller.store?.setSelected(id);
      },
      contextFallback: () => ({
        kind: controller.projectDirectory ? ContextKind.PROJECT : ContextKind.GENERAL,
        cwd: null,
        label: contextLabel(controller.projectDirectory),
      }),
      noteFailure: (/** @type {string} */ operation, /** @type {unknown} */ error) => controller.noteFailure(operation, error),
      onDisconnected: (/** @type {ConversationRuntime} */ source) => noteRuntimeDisconnected(controller, source),
    },
  });
  return runtime;
}

/**
 * Focused events publish at once. A background runtime publishes only when a page can see the
 * change; streamed text is coalesced to at most one publish a second (`docs/design.md`, "Focus
 * and the snapshot").
 * @param {Controller} controller
 * @param {ConversationRuntime | null} runtime
 * @param {ChangeInfo} info
 */
export function onRuntimeChange(controller, runtime, info) {
  const timers = controller.backgroundTimers;
  const focused = !runtime || runtime === controller.runtime;
  if (focused || info?.visible !== false) {
    const pending = runtime ? timers.get(runtime) : null;
    if (runtime && pending) {
      clearTimeout(pending);
      timers.delete(runtime);
    }
    controller.publish();
    return;
  }
  if (timers.has(runtime)) return;
  const timer = setTimeout(() => {
    timers.delete(runtime);
    if (!controller.closed) controller.publish();
  }, BACKGROUND_PUBLISH_MS);
  timer.unref?.();
  timers.set(runtime, timer);
}

/**
 * A runtime's process exited: its slot is freed and it stays in Active now as Disconnected.
 * @param {Controller} controller
 * @param {ConversationRuntime} runtime
 */
export function noteRuntimeDisconnected(controller, runtime) {
  controller.manager.noteProcessExit(asManaged(runtime));
  if (runtime && !controller.disconnectedRuntimes.includes(runtime)) controller.disconnectedRuntimes.push(runtime);
}

/**
 * Runtimes that can still show a transcript, a request, or an unread reply.
 * @param {Controller} controller
 * @returns {ConversationRuntime[]}
 */
export function trackedRuntimes(controller) {
  /** @type {Set<ConversationRuntime>} */
  const seen = new Set();
  const candidates = [controller.runtime, ...controller.manager.runtimes.values(), ...controller.disconnectedRuntimes, controller.restoreRuntime];
  for (const runtime of candidates) {
    if (runtime) seen.add(/** @type {ConversationRuntime} */ (runtime));
  }
  return [...seen];
}

/**
 * What `select-conversation` can focus: live, disconnected, or a failed start (shown in its own
 * folder). A restore not yet promoted is never focused: its saved view shows the restore's
 * progress instead.
 * @param {Controller} controller
 * @param {string} id
 * @returns {ConversationRuntime | null}
 */
export function focusTarget(controller, id) {
  const managed = controller.manager.runtimes.get(id);
  const live = (managed ? asApp(managed) : null)
    ?? controller.disconnectedRuntimes.find((runtime) => runtime.conversation.id === id);
  if (live && live === controller.restoreRuntime) return null;
  const failed = controller.failedStarts.get(id)?.runtime;
  return live ?? (failed ? asApp(failed) : null);
}

/**
 * Whether the draft is still empty, so New conversation can reuse it.
 * @param {Controller} controller
 * @param {ConversationRuntime | null} draft
 */
function emptyDraft(controller, draft) {
  if (!draft) return false;
  return !draft.conversationStarted()
    && draft.messages.length === 0
    && !controller.store?.has(draft.conversation.id)
    && !controller.manager.runtimes.has(draft.conversation.id)
    && !controller.startAttempts.contextOf(draft)
    && (draft.lifecycle === Lifecycle.DRAFT || draft.lifecycle == null);
}

/**
 * Move focus to the empty draft. Presentation only: no adapter, queue, or cancel.
 * @param {Controller} controller
 */
export function focusDraft(controller) {
  if (!emptyDraft(controller, controller.draft)) controller.draft = createRuntime(controller);
  if (controller.runtime !== controller.draft) {
    controller.runtime = controller.draft;
    controller.notePanelShown();
  }
}

/**
 * The folder a runtime starts in: the one it recorded or tried, else the context's.
 * @param {Controller} controller
 * @param {ConversationRuntime} runtime
 * @returns {string}
 */
export function contextDirectoryFor(controller, runtime) {
  const recorded = runtime?.conversation?.context?.cwd ?? controller.startAttempts.contextOf(runtime)?.cwd;
  if (typeof recorded === "string" && recorded.trim()) return resolve(recorded);
  return controller.contextDirectory();
}
