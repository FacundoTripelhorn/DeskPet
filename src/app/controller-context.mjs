/**
 * Which folder the panel shows for the focused conversation, and which folder a new one gets.
 */
import { resolve } from "node:path";
import { ContextKind } from "./context-kind.mjs";
import { Lifecycle } from "./conversation-runtime.mjs";
import { SHUTTING_DOWN } from "./controller-messages.mjs";
import { contextLabel, ensureGeneralChatDirectory } from "./general-chat.mjs";
import { asManaged } from "./manager-views.mjs";
import { validateDirectory } from "./validate.mjs";

export const CONTEXT_LOCKED = "This conversation already uses Cursor. Start a new conversation to change between General chat and a project.";
/** Why a pending Continue is dropped; only for the reader of the code. */
const CONTEXT_SWITCH = "context switch";

/** A conversation owns its recorded context from here on, even after its process stopped. */
/** @type {Set<string | undefined>} */
const OWNING_LIFECYCLES = new Set([Lifecycle.LIVE, Lifecycle.DISCONNECTED, Lifecycle.RESTORING]);

/**
 * @typedef {import("./controller.mjs").DeskPetController} Controller
 * @typedef {import("./conversation-runtime.mjs").ConversationRuntime} ConversationRuntime
 * @typedef {(typeof ContextKind)[keyof typeof ContextKind]} ContextKindValue
 * @typedef {{ kind: ContextKindValue, directory: string | null, label: string }} OwnedContext
 * @typedef {{ projectDirectory: string | null, context: { kind: ContextKindValue, label: string } }} ContextProjection
 */

/**
 * Context a conversation recorded for itself. A draft has none until its session starts.
 * @param {ConversationRuntime | null | undefined} runtime
 * @returns {OwnedContext | null}
 */
export function ownedContext(runtime) {
  const recorded = runtime?.conversation?.context;
  if (!runtime || !recorded) return null;
  if (!runtime.conversationStarted() && !OWNING_LIFECYCLES.has(runtime.lifecycle)) return null;
  if (recorded.kind === ContextKind.PROJECT && typeof recorded.cwd === "string" && recorded.cwd.trim()) {
    const directory = resolve(recorded.cwd);
    return { kind: ContextKind.PROJECT, directory, label: recorded.label || contextLabel(directory) };
  }
  if (recorded.kind === ContextKind.GENERAL) {
    return { kind: ContextKind.GENERAL, directory: null, label: recorded.label || contextLabel(null) };
  }
  return null;
}

/**
 * The draft folder, as the snapshot describes it when the draft is what is on screen.
 * @param {string | null} projectDirectory
 * @returns {ContextProjection}
 */
export function draftContextProjection(projectDirectory) {
  return {
    projectDirectory,
    context: {
      kind: projectDirectory ? ContextKind.PROJECT : ContextKind.GENERAL,
      label: contextLabel(projectDirectory),
    },
  };
}

/**
 * The context the panel shows for the focused conversation. A started conversation uses the
 * folder it recorded, one that tried to start its attempt's folder, and a draft the draft
 * folder. Focusing a runtime does not copy that folder onto `projectDirectory`.
 * @param {Controller} controller
 * @returns {ContextProjection}
 */
export function shownContext(controller) {
  const owned = ownedContext(controller.runtime) ?? controller.startAttempts.shownContextOf(controller.runtime);
  if (!owned) return draftContextProjection(controller.projectDirectory);
  return {
    projectDirectory: owned.directory,
    context: { kind: /** @type {ContextKindValue} */ (owned.kind), label: owned.label },
  };
}

/**
 * Folder for the next empty draft. New conversation inherits the conversation on screen
 * (`docs/design.md`, "Focus and the snapshot"). An unstarted draft keeps its own folder.
 * @param {Controller} controller
 * @returns {string | null}
 */
export function directoryForNewConversation(controller) {
  const owned = ownedContext(controller.runtime);
  if (owned) return owned.directory;
  return controller.projectDirectory;
}

/**
 * A conversation keeps its context once it has, or is getting, a Cursor session.
 * @param {Controller} controller
 */
export function assertContextChangeAllowed(controller) {
  if (controller.conversationStarted()) throw new Error(CONTEXT_LOCKED);
}

/**
 * Pick the draft's project before it has a session. A handshake-only process in another folder
 * is stopped so the next start gets a fresh one.
 * @param {Controller} controller
 * @param {unknown} directory
 */
export async function setProjectDirectory(controller, directory) {
  if (controller.closed) throw new Error(SHUTTING_DOWN);
  const next = validateDirectory(directory);
  assertContextChangeAllowed(controller);
  controller.projectDirectory = next;
  const adapter = controller.runtime.adapter;
  if (adapter && !adapter.disposed && resolve(adapter.cwd) !== next) {
    await controller.manager.serialize(() => releaseHandshake(controller));
  }
  controller.publish();
  return controller.snapshot();
}

/**
 * Stop the current conversation's handshake-only process (it never opened a session) so the
 * next start gets a fresh one. A process bound to a session is never touched here.
 * @param {Controller} controller
 */
async function releaseHandshake(controller) {
  const runtime = controller.runtime;
  if (!runtime.adapter || runtime.hasBoundSlot()) return;
  await controller.manager.release(asManaged(runtime));
}

/**
 * Go back to General chat before the conversation has a session.
 * @param {Controller} controller
 */
export function useGeneralChat(controller) {
  if (controller.closed) throw new Error(SHUTTING_DOWN);
  assertContextChangeAllowed(controller);
  controller.projectDirectory = null;
  controller.publish();
  return controller.snapshot();
}

/**
 * Context switch: focus a draft in the other context. A live conversation keeps its own folder
 * and keeps running; nothing is cancelled, ended or replaced (`docs/design.md`, "Focus and the
 * snapshot"). Only main-process-selected directories are accepted by the IPC boundary.
 * @param {Controller} controller
 * @param {unknown} directory
 */
export function switchContext(controller, directory) {
  if (controller.closed) throw new Error(SHUTTING_DOWN);
  const next = directory == null ? null : validateDirectory(directory);
  if (next === controller.projectDirectory && !controller.viewing && controller.runtime === controller.draft) return controller.snapshot();
  controller.abandonResume(CONTEXT_SWITCH);
  controller.projectDirectory = next;
  controller.focusDraft();
  if (controller.viewing) controller.closeViewing();
  controller.publish();
  return controller.snapshot();
}

/**
 * The working directory for the current conversation: the selected project, or the
 * general-chat folder under userData. Never a temp dir or the app folder.
 * @param {Controller} controller
 * @returns {string}
 */
export function contextDirectory(controller) {
  if (controller.projectDirectory) return validateDirectory(controller.projectDirectory);
  const configured = typeof controller.generalChatDirectory === "function"
    ? controller.generalChatDirectory()
    : controller.generalChatDirectory;
  return ensureGeneralChatDirectory(configured);
}
