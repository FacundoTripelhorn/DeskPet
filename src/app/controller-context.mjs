/**
 * Which folder the panel shows for the focused conversation, and which folder a new one gets.
 */
import { resolve } from "node:path";
import { ContextKind } from "./context-kind.mjs";
import { Lifecycle } from "./conversation-runtime.mjs";
import { contextLabel } from "./general-chat.mjs";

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
