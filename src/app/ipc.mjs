// @ts-nocheck -- not type-clean yet; remove this line once `npm run typecheck` passes without it (see tsconfig.core.json).
import {
  assertEmpty,
  validateAnswer,
  validateConversationRef,
  validateMove,
  validateOpen,
  validatePreviews,
  validateCancel,
  validateDismissFailedStart,
  validateEndSession,
  validatePresented,
  validateQueuedMessageRef,
  validateTargetedPrompt,
  validateRename,
  validateSeen,
} from "./validate.mjs";
import { Surface } from "./surface.mjs";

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

/**
 * Dismiss the Couldn't start conversation the panel shows, without retrying it. Like `end-session`
 * it acts only on the shown conversation (architecture §5.1); it ends and cancels nothing.
 */
export const DISMISS_FAILED_START = "dismiss-failed-start";

/**
 * Narrow action list for the Electron bridge.
 * The renderer never names a shell command, a filesystem path, or an ACP method.
 * Directory selection comes from the main-process folder dialog (`chooseDirectory`).
 * The Cursor session starts with the first `send-prompt`; there is no separate create action.
 * Saved conversations are named by their DeskPet id only; the files stay in the main process.
 * `continue-conversation` restores a saved conversation's original Cursor session via `session/load`
 * (Issue #7 phase 3). The renderer names only the DeskPet conversation id, never a provider session.
 * `placePet` lets the main process clamp a drag target before it is stored.
 * `dismiss-first-run-help` and `open-install-guide` take no input. The first can only hide the
 * optional welcome; the second asks the main process to open `CURSOR_INSTALL_GUIDE_URL`.
 * The pet window's Quick Bubble (Issue #17) gets three narrow actions of its own. `set-quick-bubble`
 * only shows or hides the bubble. `quick-send-prompt` and `quick-cancel` are the panel's
 * `send-prompt` and `cancel` with the same validation, and they work only while the bubble is
 * open. None of them can name a path, a command, a session, or a conversation.
 * Unread replies (Issue #26): `mark-seen` (panel) and `quick-mark-seen` (pet) report reply ids
 * whose end is on screen. They change something only when the main process says, through
 * `deps.isFocused`, that the reporting window is visible and focused right now, and only for the
 * conversation that surface shows. Without that dependency they fail closed. `mark-conversation-read`
 * and `mark-all-read` are the explicit fallbacks. `open-unread` takes no input and opens the
 * panel on the newest unread conversation the bubble does not show; it marks nothing read.
 * Approval (Issue #19): `answer-permission` is the panel's only way to answer a waiting command
 * request, with ids, "allow" or "deny" and the fingerprint the card showed. The pet window has no
 * such action. Allow once also needs `deps.isFocused()` and `deps.focusedSince()` from the main
 * process; without them it fails closed. The controller checks the rest. `review-request` (pet
 * window, no input) only opens the panel on the conversation whose request waits.
 */
const ACTIONS = new Set([
  "get-snapshot",
  "refresh-status",
  "pick-directory",
  "switch-project-context",
  "switch-general-context",
  "use-general-chat",
  "new-conversation",
  "list-conversations",
  "select-conversation",
  "continue-conversation",
  "rename-conversation",
  "delete-conversation",
  "send-prompt",
  "remove-queued",
  "cancel",
  "set-panel-open",
  "set-quick-bubble",
  "quick-send-prompt",
  "quick-cancel",
  "set-desktop-previews",
  "mark-seen",
  "quick-mark-seen",
  "mark-conversation-read",
  "mark-all-read",
  "open-unread",
  "dismiss-first-run-help",
  "open-install-guide",
  "move-pet",
  "quit",
  "answer-permission",
  "review-request",
  "end-session",
  DISMISS_FAILED_START,
  "approval-presented",
]);

export function knownIpcActions() {
  return [...ACTIONS];
}

export async function dispatchIpc(controller, action, payload, deps = {}) {
  if (typeof action !== "string" || !ACTIONS.has(action)) {
    throw new Error("Unknown IPC action.");
  }
  switch (action) {
    case "get-snapshot":
      assertEmpty(payload);
      return controller.snapshot();
    case "refresh-status":
      assertEmpty(payload);
      return controller.refreshStatus();
    case "pick-directory": {
      assertEmpty(payload);
      if (typeof deps.chooseDirectory !== "function") {
        throw new Error("Directory selection is unavailable.");
      }
      controller.assertContextChangeAllowed();
      const picked = await deps.chooseDirectory();
      if (picked == null || picked === "") return controller.snapshot();
      return controller.setProjectDirectory(picked);
    }
    case "use-general-chat":
      assertEmpty(payload);
      return controller.useGeneralChat();
    case "switch-project-context": {
      assertEmpty(payload);
      if (typeof deps.chooseDirectory !== "function") throw new Error("Directory selection is unavailable.");
      // One live session keeps today's refusal, before the native picker opens.
      // A higher limit only chooses the next draft's folder. The working conversation
      // is not cancelled, disposed, or replaced (architecture §5.4).
      if ((controller.manager?.maxLiveSessions ?? 1) <= 1) controller.assertConversationIdle();
      const selected = await deps.chooseDirectory();
      if (!selected) return controller.snapshot();
      return controller.switchContext(selected);
    }
    case "switch-general-context":
      assertEmpty(payload);
      return controller.switchContext(null);
    case "new-conversation":
      assertEmpty(payload);
      return controller.newConversation();
    case "list-conversations":
      assertEmpty(payload);
      return controller.loadHistory();
    case "select-conversation":
      return controller.selectConversation(validateConversationRef(payload, { allowNull: true }));
    case "continue-conversation":
      return controller.continueConversation(validateConversationRef(payload));
    case "rename-conversation": {
      const { id, title } = validateRename(payload);
      return controller.renameConversation(id, title);
    }
    case "delete-conversation":
      return controller.deleteConversation(validateConversationRef(payload));
    case "send-prompt": {
      let targeted;
      try {
        targeted = validateTargetedPrompt(payload);
      } catch (error) {
        error.unsent = true;
        throw error;
      }
      return controller.sendPromptTo(Surface.PANEL, targeted.conversationId, targeted.text);
    }
    case "cancel":
      return controller.cancelTo(Surface.PANEL, validateCancel(payload));
    case "remove-queued": {
      const queued = validateQueuedMessageRef(payload);
      return controller.removeQueuedTo(Surface.PANEL, queued.conversationId, queued.id);
    }
    case "end-session":
      return controller.endSession(validateEndSession(payload));
    case DISMISS_FAILED_START:
      return controller.dismissFailedStart(validateDismissFailedStart(payload));
    case "approval-presented":
      controller.reportApprovalsPresented(validatePresented(payload));
      return controller.snapshot();
    case "set-panel-open":
      controller.setPanelOpen(validateOpen(payload));
      return controller.snapshot();
    case "set-quick-bubble":
      return controller.setQuickBubbleOpen(validateOpen(payload));
    case "quick-send-prompt": {
      let targeted;
      try {
        targeted = validateTargetedPrompt(payload);
        controller.assertQuickBubbleOpen();
      } catch (error) {
        // Nothing reached the controller, so the bubble puts the draft back.
        error.unsent = true;
        throw error;
      }
      return controller.sendPromptTo(Surface.QUICK, targeted.conversationId, targeted.text);
    }
    case "quick-cancel":
      controller.assertQuickBubbleOpen();
      return controller.cancelTo(Surface.QUICK, validateCancel(payload));
    case "set-desktop-previews":
      return controller.setDesktopPreviews(validatePreviews(payload));
    case "mark-seen":
    case "quick-mark-seen": {
      const { conversationId, messageIds } = validateSeen(payload);
      // A window in the background, minimized, or hidden has not shown anything to anyone.
      if (typeof deps.isFocused !== "function" || deps.isFocused() !== true) return controller.snapshot();
      return controller.acknowledgeSeen(action === "mark-seen" ? Surface.PANEL : Surface.QUICK, conversationId, messageIds);
    }
    case "answer-permission": {
      const answer = validateAnswer(payload);
      const focused = typeof deps.isFocused === "function" && deps.isFocused() === true;
      const since = typeof deps.focusedSince === "function" ? Number(deps.focusedSince()) : Number.NaN;
      return controller.answerPermission(answer, { focused, focusedSince: since });
    }
    case "mark-conversation-read":
      return controller.markConversationRead(validateConversationRef(payload));
    case "mark-all-read":
      assertEmpty(payload);
      return controller.markAllRead();
    case "review-request":
      assertEmpty(payload);
      // Opens the panel on the active conversation; it cannot answer anything.
      return controller.reviewApprovals();
    case "open-unread":
      assertEmpty(payload);
      // Only the Quick Bubble asks for this, and it already shows the active conversation.
      return controller.openUnread({ elsewhere: true });
    case "dismiss-first-run-help":
      assertEmpty(payload);
      return controller.dismissFirstRunHelp();
    case "open-install-guide":
      assertEmpty(payload);
      if (typeof deps.openInstallGuide !== "function") throw new Error("Opening the install guide is unavailable.");
      try {
        await deps.openInstallGuide();
      } catch (error) {
        // The OS message can name a browser path or a user folder; keep at most its code.
        const code = typeof error?.code === "string" && /^E[A-Z0-9_]{1,30}$/.test(error.code) ? ` (${error.code})` : "";
        try {
          deps.log?.(`Opening the install guide failed${code}.`);
        } catch {
          // Logging must never change the result.
        }
        throw new Error(INSTALL_GUIDE_FAILED);
      }
      return controller.snapshot();
    case "move-pet": {
      const requested = validateMove(payload);
      const placed = typeof deps.placePet === "function" ? validateMove(deps.placePet(requested)) : requested;
      controller.movePet(placed);
      return controller.snapshot();
    }
    case "quit":
      assertEmpty(payload);
      return controller.shutdown();
    default:
      throw new Error("Unknown IPC action.");
  }
}
