/**
 * IPC channel names that the sandboxed preloads and the main process both use. Pure, with no
 * imports and no Node or Electron access, so a preload bundle can include it. Each channel is
 * defined here once; the preloads send and listen on these names, and main registers and sends
 * under them. Each key is its channel's name after `deskpet:`, in capitals with `_` for `-`.
 * The visual-test harness contract keeps its own copy as test data, and the harness boundary
 * test checks that main's routes match it.
 */

/** Every DeskPet IPC channel. Which window may use each route is main's route table. */
export const IpcChannel = Object.freeze({
  // Page → main, answered (`invoke`). Both windows.
  GET_SNAPSHOT: "deskpet:get-snapshot",
  // Page → main, answered. The panel only.
  REFRESH_STATUS: "deskpet:refresh-status",
  PICK_DIRECTORY: "deskpet:pick-directory",
  USE_GENERAL_CHAT: "deskpet:use-general-chat",
  SWITCH_PROJECT_CONTEXT: "deskpet:switch-project-context",
  SWITCH_GENERAL_CONTEXT: "deskpet:switch-general-context",
  NEW_CONVERSATION: "deskpet:new-conversation",
  LIST_CONVERSATIONS: "deskpet:list-conversations",
  SELECT_CONVERSATION: "deskpet:select-conversation",
  CONTINUE_CONVERSATION: "deskpet:continue-conversation",
  RENAME_CONVERSATION: "deskpet:rename-conversation",
  DELETE_CONVERSATION: "deskpet:delete-conversation",
  SEND_PROMPT: "deskpet:send-prompt",
  CANCEL: "deskpet:cancel",
  REMOVE_QUEUED: "deskpet:remove-queued",
  /** The panel calls it with `{ conversationId }`. */
  DISMISS_FAILED_START: "deskpet:dismiss-failed-start",
  END_SESSION: "deskpet:end-session",
  CLOSE_PANEL: "deskpet:close-panel",
  /** The Dock button: `{ docked: boolean }`. Main moves the windows; nothing else changes. */
  SET_PANEL_DOCKED: "deskpet:set-panel-docked",
  UPDATE_SETTINGS: "deskpet:update-settings",
  CHANGE_SHORTCUT: "deskpet:change-shortcut",
  SET_SHORTCUT_RECORDING: "deskpet:set-shortcut-recording",
  MARK_SEEN: "deskpet:mark-seen",
  ANSWER_PERMISSION: "deskpet:answer-permission",
  MARK_READ: "deskpet:mark-read",
  MARK_ALL_READ: "deskpet:mark-all-read",
  DISMISS_FIRST_RUN_HELP: "deskpet:dismiss-first-run-help",
  OPEN_INSTALL_GUIDE: "deskpet:open-install-guide",
  QUIT: "deskpet:quit",
  // Page → main, answered. The pet window only.
  OPEN_PANEL: "deskpet:open-panel",
  PET_CLOSE_PANEL: "deskpet:pet-close-panel",
  SET_QUICK_BUBBLE: "deskpet:set-quick-bubble",
  QUICK_SEND: "deskpet:quick-send",
  QUICK_CANCEL: "deskpet:quick-cancel",
  QUICK_MARK_SEEN: "deskpet:quick-mark-seen",
  OPEN_UNREAD: "deskpet:open-unread",
  REVIEW_REQUEST: "deskpet:review-request",
  OPEN_PROBLEM: "deskpet:open-problem",
  MOVE_PET: "deskpet:move-pet",
  // Page → main, one way (`send`).
  SET_PASSTHROUGH: "deskpet:set-passthrough",
  PANEL_DRAFT: "deskpet:panel-draft",
  APPROVAL_PRESENTED: "deskpet:approval-presented",
  // Main → page.
  SNAPSHOT: "deskpet:snapshot",
  PET_LAYOUT: "deskpet:pet-layout",
  PANEL_LAYOUT: "deskpet:panel-layout",
  FOCUS_QUICK_COMPOSER: "deskpet:focus-quick-composer",
  KEEP_PANEL_DRAFT: "deskpet:keep-panel-draft",
  SHOW_REQUEST: "deskpet:show-request",
  OPEN_VIEW: "deskpet:open-view",
});
