import {
  assertEmpty,
  validateConversationRef,
  validateMove,
  validateOpen,
  validatePreviews,
  validatePrompt,
  validateQueuedMessageRef,
  validateRename,
} from "./validate.mjs";

/**
 * The only address the renderer can ask DeskPet to open. It is fixed here, so no
 * message from a page, a reply, or a file can choose where the browser goes.
 */
export const CURSOR_INSTALL_GUIDE_URL = "https://cursor.com/docs/cli/installation";

/** What the panel shows when the browser cannot be opened. The OS error text is never returned or logged. */
export const INSTALL_GUIDE_FAILED = "Could not open Cursor's install guide.";

/**
 * Narrow action list for the Electron bridge.
 * The renderer never names a shell command, a filesystem path, or an ACP method.
 * Directory selection comes from the main-process folder dialog (`chooseDirectory`).
 * The Cursor session starts with the first `send-prompt`; there is no separate create action.
 * Saved conversations are named by their DeskPet id only; the files stay in the main process.
 * `placePet` lets the main process clamp a drag target before it is stored.
 * `dismiss-first-run-help` and `open-install-guide` take no input. The first can only hide the
 * optional welcome; the second asks the main process to open `CURSOR_INSTALL_GUIDE_URL`.
 * The pet window's Quick Bubble (Issue #17) gets three narrow actions of its own. `set-quick-bubble`
 * only shows or hides the bubble. `quick-send-prompt` and `quick-cancel` are the panel's
 * `send-prompt` and `cancel` with the same validation, and they work only while the bubble is
 * open. None of them can name a path, a command, a session, or a conversation.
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
  "dismiss-first-run-help",
  "open-install-guide",
  "move-pet",
  "quit",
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
      // Refuse busy transitions before opening a native picker.
      controller.assertConversationIdle();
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
    case "rename-conversation": {
      const { id, title } = validateRename(payload);
      return controller.renameConversation(id, title);
    }
    case "delete-conversation":
      return controller.deleteConversation(validateConversationRef(payload));
    case "send-prompt": {
      let text;
      try {
        text = validatePrompt(payload);
      } catch (error) {
        error.unsent = true;
        throw error;
      }
      return controller.sendPrompt(text);
    }
    case "cancel":
      assertEmpty(payload);
      return controller.cancel();
    case "remove-queued":
      return controller.removeQueuedMessage(validateQueuedMessageRef(payload));
    case "set-panel-open":
      controller.setPanelOpen(validateOpen(payload));
      return controller.snapshot();
    case "set-quick-bubble":
      return controller.setQuickBubbleOpen(validateOpen(payload));
    case "quick-send-prompt": {
      let text;
      try {
        controller.assertQuickBubbleOpen();
        text = validatePrompt(payload);
      } catch (error) {
        // Nothing reached the controller, so the bubble puts the draft back.
        error.unsent = true;
        throw error;
      }
      return controller.sendPrompt(text);
    }
    case "quick-cancel":
      assertEmpty(payload);
      controller.assertQuickBubbleOpen();
      return controller.cancel();
    case "set-desktop-previews":
      return controller.setDesktopPreviews(validatePreviews(payload));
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
