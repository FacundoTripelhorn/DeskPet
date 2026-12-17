import {
  assertEmpty,
  validateAnswer,
  validateConversationRef,
  validateMove,
  validateOpen,
  validateCancel,
  validateDismissFailedStart,
  validateEndSession,
  validatePresented,
  validateQueuedMessageRef,
  validateTargetedPrompt,
  validateRename,
  validateSeen,
} from "./validate.mjs";
import { withFolderChoice } from "./folder-choice.mjs";
import { Surface } from "./surface.mjs";
import { IpcAction, isIpcAction } from "./ipc-actions.mjs";

export { IpcAction, knownIpcActions } from "./ipc-actions.mjs";

/**
 * The only address the renderer can ask DeskPet to open. It is fixed here, so no
 * message from a page, a reply, or a file can choose where the browser goes.
 */
export const CURSOR_INSTALL_GUIDE_URL = "https://cursor.com/docs/cli/installation";

/**
 * The message a failed IPC call returns to a page: one line, at most 500 characters.
 * @param {unknown} error
 */
export function publicError(error) {
  const message = error instanceof Error ? error.message : "DeskPet could not complete that action.";
  return message.replace(/\s+/g, " ").slice(0, 500);
}

/** What the panel shows when the browser cannot be opened. The OS error text is never returned or logged. */
export const INSTALL_GUIDE_FAILED = "Could not open Cursor's install guide.";


/** @typedef {import("../renderer/types").Snapshot} Snapshot */
/** @typedef {(...args: any[]) => unknown} SnapshotAction allow-suppression: the controller checks its own arguments */
/** @typedef {(...args: any[]) => unknown} CheckAction allow-suppression: the controller checks its own arguments */

/**
 * The controller methods the routes call. A SnapshotAction returns the snapshot the page shows
 * next; a CheckAction throws when the action is not allowed and returns nothing the page needs.
 * @typedef {object} IpcController
 * @property {SnapshotAction} acknowledgeSeen
 * @property {SnapshotAction} answerPermission
 * @property {SnapshotAction} cancelTo
 * @property {SnapshotAction} continueConversation
 * @property {SnapshotAction} deleteConversation
 * @property {SnapshotAction} dismissFailedStart
 * @property {SnapshotAction} dismissFirstRunHelp
 * @property {SnapshotAction} endSession
 * @property {SnapshotAction} loadHistory
 * @property {SnapshotAction} markAllRead
 * @property {SnapshotAction} markConversationRead
 * @property {SnapshotAction} newConversation
 * @property {SnapshotAction} openUnread
 * @property {SnapshotAction} refreshStatus
 * @property {SnapshotAction} removeQueuedTo
 * @property {SnapshotAction} renameConversation
 * @property {SnapshotAction} reviewApprovals
 * @property {SnapshotAction} selectConversation
 * @property {SnapshotAction} showFocusedConversation
 * @property {SnapshotAction} sendPromptTo
 * @property {SnapshotAction} setProjectDirectory
 * @property {SnapshotAction} setQuickBubbleOpen
 * @property {SnapshotAction} shutdown
 * @property {SnapshotAction} snapshot
 * @property {SnapshotAction} switchContext
 * @property {SnapshotAction} updateSettings
 * @property {SnapshotAction} changeShortcut
 * @property {SnapshotAction} setShortcutRecording
 * @property {SnapshotAction} useGeneralChat
 * @property {CheckAction} assertContextChangeAllowed
 * @property {CheckAction} assertQuickBubbleOpen
 * @property {CheckAction} movePet
 * @property {CheckAction} reportApprovalsPresented
 * @property {CheckAction} setPanelOpen
 * @property {() => void} publish
 */

/**
 * What only the main process can tell or do for a route.
 * @typedef {object} IpcDeps
 * @property {() => Promise<string | null | undefined> | string | null | undefined} [chooseDirectory]
 * @property {() => boolean} [isFocused]
 * @property {() => number} [focusedSince]
 * @property {() => Promise<unknown> | unknown} [openInstallGuide]
 * @property {(message: string) => void} [log]
 * @property {(requested: { x: number, y: number }) => unknown} [placePet]
 */

/**
 * Marks a renderer input error as one where nothing reached the controller, so the page keeps the draft.
 * @param {unknown} error
 */
function unsent(error) {
  if (error && typeof error === "object") Object.assign(error, { unsent: true });
  return error;
}

/**
 * The OS error code of a failure, if it has a plain one. The OS message is never kept.
 * @param {unknown} error
 */
function plainErrorCode(error) {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  return typeof code === "string" && /^E[A-Z0-9_]{1,30}$/.test(code) ? ` (${code})` : "";
}

/**
 * Validates one renderer request and runs it on the controller.
 * @param {IpcController} controller
 * @param {unknown} action
 * @param {unknown} payload
 * @param {IpcDeps} [deps]
 * @returns {Promise<Snapshot>}
 */
export function dispatchIpc(controller, action, payload, deps = {}) {
  // The controller builds its snapshot in untyped code, so its shape is asserted here, once.
  return /** @type {Promise<Snapshot>} */ (routeIpc({ controller, action, payload, deps }));
}

/** @param {{ controller: IpcController, action: unknown, payload: unknown, deps: IpcDeps }} request */
async function routeIpc(request) {
  const { controller, action, payload, deps } = request;
  if (!isIpcAction(action)) {
    throw new Error("Unknown IPC action.");
  }
  switch (action) {
    case IpcAction.GET_SNAPSHOT:
      assertEmpty(payload);
      return controller.snapshot();
    case IpcAction.REFRESH_STATUS:
      assertEmpty(payload);
      return controller.refreshStatus();
    case IpcAction.PICK_DIRECTORY: {
      assertEmpty(payload);
      if (typeof deps.chooseDirectory !== "function") {
        throw new Error("Directory selection is unavailable.");
      }
      controller.assertContextChangeAllowed();
      const choose = deps.chooseDirectory;
      const picked = await withFolderChoice(controller, async () => choose());
      if (picked == null || picked === "") return controller.snapshot();
      return controller.setProjectDirectory(picked);
    }
    case IpcAction.USE_GENERAL_CHAT:
      assertEmpty(payload);
      return controller.useGeneralChat();
    case IpcAction.SWITCH_PROJECT_CONTEXT: {
      assertEmpty(payload);
      if (typeof deps.chooseDirectory !== "function") throw new Error("Directory selection is unavailable.");
      // It only chooses the next draft's folder. The working conversation is not cancelled,
      // disposed, or replaced (`docs/design.md`, "Focus and the snapshot").
      const choose = deps.chooseDirectory;
      const selected = await withFolderChoice(controller, async () => choose());
      if (!selected) return controller.snapshot();
      return controller.switchContext(selected);
    }
    case IpcAction.SWITCH_GENERAL_CONTEXT:
      assertEmpty(payload);
      return controller.switchContext(null);
    case IpcAction.NEW_CONVERSATION:
      assertEmpty(payload);
      return controller.newConversation();
    case IpcAction.LIST_CONVERSATIONS:
      assertEmpty(payload);
      return controller.loadHistory();
    case IpcAction.SELECT_CONVERSATION:
      return controller.selectConversation(validateConversationRef(payload, { allowNull: true }));
    case IpcAction.CONTINUE_CONVERSATION:
      return controller.continueConversation(validateConversationRef(payload));
    case IpcAction.RENAME_CONVERSATION: {
      const { id, title } = validateRename(payload);
      return controller.renameConversation(id, title);
    }
    case IpcAction.DELETE_CONVERSATION:
      return controller.deleteConversation(validateConversationRef(payload));
    case IpcAction.SEND_PROMPT: {
      let targeted;
      try {
        targeted = validateTargetedPrompt(payload);
      } catch (error) {
        throw unsent(error);
      }
      return controller.sendPromptTo(Surface.PANEL, targeted.conversationId, targeted.text);
    }
    case IpcAction.CANCEL:
      return controller.cancelTo(Surface.PANEL, validateCancel(payload));
    case IpcAction.REMOVE_QUEUED: {
      const queued = validateQueuedMessageRef(payload);
      return controller.removeQueuedTo(Surface.PANEL, queued.conversationId, queued.id);
    }
    case IpcAction.END_SESSION:
      return controller.endSession(validateEndSession(payload));
    case IpcAction.DISMISS_FAILED_START:
      return controller.dismissFailedStart(validateDismissFailedStart(payload));
    case IpcAction.APPROVAL_PRESENTED:
      controller.reportApprovalsPresented(validatePresented(payload));
      return controller.snapshot();
    case IpcAction.SET_PANEL_OPEN:
      controller.setPanelOpen(validateOpen(payload));
      return controller.snapshot();
    case IpcAction.SET_QUICK_BUBBLE:
      return controller.setQuickBubbleOpen(validateOpen(payload));
    case IpcAction.QUICK_SEND_PROMPT: {
      let targeted;
      try {
        targeted = validateTargetedPrompt(payload);
        controller.assertQuickBubbleOpen();
      } catch (error) {
        // Nothing reached the controller, so the bubble puts the draft back.
        throw unsent(error);
      }
      return controller.sendPromptTo(Surface.QUICK, targeted.conversationId, targeted.text);
    }
    case IpcAction.QUICK_CANCEL:
      controller.assertQuickBubbleOpen();
      return controller.cancelTo(Surface.QUICK, validateCancel(payload));
    case IpcAction.UPDATE_SETTINGS:
      return controller.updateSettings(payload);
    case IpcAction.CHANGE_SHORTCUT:
      return controller.changeShortcut(payload);
    case IpcAction.SET_SHORTCUT_RECORDING:
      return controller.setShortcutRecording(payload);
    case IpcAction.MARK_SEEN:
    case IpcAction.QUICK_MARK_SEEN: {
      const { conversationId, messageIds } = validateSeen(payload);
      // A window in the background, minimized, or hidden has not shown anything to anyone.
      if (typeof deps.isFocused !== "function" || deps.isFocused() !== true) return controller.snapshot();
      return controller.acknowledgeSeen(action === IpcAction.MARK_SEEN ? Surface.PANEL : Surface.QUICK, conversationId, messageIds);
    }
    case IpcAction.ANSWER_PERMISSION: {
      const answer = validateAnswer(payload);
      const focused = typeof deps.isFocused === "function" && deps.isFocused() === true;
      const since = typeof deps.focusedSince === "function" ? Number(deps.focusedSince()) : Number.NaN;
      return controller.answerPermission(answer, { focused, focusedSince: since });
    }
    case IpcAction.MARK_CONVERSATION_READ:
      return controller.markConversationRead(validateConversationRef(payload));
    case IpcAction.MARK_ALL_READ:
      assertEmpty(payload);
      return controller.markAllRead();
    case IpcAction.REVIEW_REQUEST:
      assertEmpty(payload);
      // Opens the panel on the active conversation; it cannot answer anything.
      return controller.reviewApprovals();
    case IpcAction.OPEN_PROBLEM:
      assertEmpty(payload);
      // The desktop problem bubble: the focused conversation's chat, never a reconnect.
      return controller.showFocusedConversation();
    case IpcAction.OPEN_UNREAD:
      assertEmpty(payload);
      // Only the Quick Bubble asks for this, and it already shows the active conversation.
      return controller.openUnread({ elsewhere: true });
    case IpcAction.DISMISS_FIRST_RUN_HELP:
      assertEmpty(payload);
      return controller.dismissFirstRunHelp();
    case IpcAction.OPEN_INSTALL_GUIDE:
      assertEmpty(payload);
      if (typeof deps.openInstallGuide !== "function") throw new Error("Opening the install guide is unavailable.");
      try {
        await deps.openInstallGuide();
      } catch (error) {
        // The OS message can name a browser path or a user folder; keep at most its code.
        const code = plainErrorCode(error);
        try {
          deps.log?.(`Opening the install guide failed${code}.`);
        } catch {
          // Logging must never change the result.
        }
        throw new Error(INSTALL_GUIDE_FAILED);
      }
      return controller.snapshot();
    case IpcAction.MOVE_PET: {
      const requested = validateMove(payload);
      const placed = typeof deps.placePet === "function" ? validateMove(deps.placePet(requested)) : requested;
      controller.movePet(placed);
      return controller.snapshot();
    }
    case IpcAction.QUIT:
      assertEmpty(payload);
      return controller.shutdown();
    default:
      throw new Error("Unknown IPC action.");
  }
}
