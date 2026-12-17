/**
 * The IPC action names `dispatchIpc` accepts, each defined once. Main's route table and its
 * one-way handlers name each channel's action by these keys. Each key is its action's name in
 * capitals with `_` for `-`. The comment below says what each one may do.
 */
export const IpcAction = Object.freeze({
  GET_SNAPSHOT: "get-snapshot",
  REFRESH_STATUS: "refresh-status",
  PICK_DIRECTORY: "pick-directory",
  SWITCH_PROJECT_CONTEXT: "switch-project-context",
  SWITCH_GENERAL_CONTEXT: "switch-general-context",
  USE_GENERAL_CHAT: "use-general-chat",
  NEW_CONVERSATION: "new-conversation",
  LIST_CONVERSATIONS: "list-conversations",
  SELECT_CONVERSATION: "select-conversation",
  CONTINUE_CONVERSATION: "continue-conversation",
  RENAME_CONVERSATION: "rename-conversation",
  DELETE_CONVERSATION: "delete-conversation",
  SEND_PROMPT: "send-prompt",
  REMOVE_QUEUED: "remove-queued",
  CANCEL: "cancel",
  SET_PANEL_OPEN: "set-panel-open",
  SET_QUICK_BUBBLE: "set-quick-bubble",
  QUICK_SEND_PROMPT: "quick-send-prompt",
  QUICK_CANCEL: "quick-cancel",
  UPDATE_SETTINGS: "update-settings",
  CHANGE_SHORTCUT: "change-shortcut",
  SET_SHORTCUT_RECORDING: "set-shortcut-recording",
  MARK_SEEN: "mark-seen",
  QUICK_MARK_SEEN: "quick-mark-seen",
  MARK_CONVERSATION_READ: "mark-conversation-read",
  MARK_ALL_READ: "mark-all-read",
  OPEN_UNREAD: "open-unread",
  DISMISS_FIRST_RUN_HELP: "dismiss-first-run-help",
  OPEN_INSTALL_GUIDE: "open-install-guide",
  MOVE_PET: "move-pet",
  QUIT: "quit",
  ANSWER_PERMISSION: "answer-permission",
  REVIEW_REQUEST: "review-request",
  OPEN_PROBLEM: "open-problem",
  END_SESSION: "end-session",
  /**
   * Dismiss the Couldn't start conversation the panel shows, without retrying it. Like
   * `END_SESSION` it acts only on the shown conversation (`docs/design.md`, "IPC ownership"); it ends and
   * cancels nothing.
   */
  DISMISS_FAILED_START: "dismiss-failed-start",
  APPROVAL_PRESENTED: "approval-presented",
});

/** @typedef {typeof IpcAction[keyof typeof IpcAction]} IpcActionName */

/**
 * Narrow action list for the Electron bridge: exactly the `IpcAction` names.
 * The renderer never names a shell command, a filesystem path, or an ACP method.
 * Directory selection comes from the main-process folder dialog (`chooseDirectory`).
 * The Cursor session starts with the first `send-prompt`; there is no separate create action.
 * Saved conversations are named by their DeskPet id only; the files stay in the main process.
 * `continue-conversation` restores a saved conversation's original Cursor session via `session/load`
 *. The renderer names only the DeskPet conversation id, never a provider session.
 * `placePet` lets the main process clamp a drag target before it is stored.
 * `dismiss-first-run-help` and `open-install-guide` take no input. The first can only hide the
 * optional welcome; the second asks the main process to open `CURSOR_INSTALL_GUIDE_URL`.
 * The pet window's Quick Bubble gets three narrow actions of its own. `set-quick-bubble`
 * only shows or hides the bubble. `quick-send-prompt` and `quick-cancel` are the panel's
 * `send-prompt` and `cancel` with the same validation, and they work only while the bubble is
 * open. None of them can name a path, a command, a session, or a conversation.
 * Unread replies: `mark-seen` (panel) and `quick-mark-seen` (pet) report reply ids
 * whose end is on screen. They change something only when the main process says, through
 * `deps.isFocused`, that the reporting window is visible and focused right now, and only for the
 * conversation that surface shows. Without that dependency they fail closed. `mark-conversation-read`
 * and `mark-all-read` are the explicit fallbacks. `open-unread` takes no input and opens the
 * panel on the newest unread conversation the bubble does not show; it marks nothing read.
 * Approval: `answer-permission` is the panel's only way to answer a waiting command
 * request, with ids, "allow" or "deny" and the fingerprint the card showed. The pet window has no
 * such action. Allow once also needs `deps.isFocused()` and `deps.focusedSince()` from the main
 * process; without them it fails closed. The controller checks the rest. `review-request` (pet
 * window, no input) only opens the panel on the conversation whose request waits.
 */
const ACTIONS = new Set(Object.values(IpcAction));

/**
 * @param {unknown} action
 * @returns {action is IpcActionName}
 */
export function isIpcAction(action) {
  return typeof action === "string" && ACTIONS.has(/** @type {IpcActionName} */ (action));
}

/** @returns {IpcActionName[]} every action `dispatchIpc` accepts */
export function knownIpcActions() {
  return [...ACTIONS];
}
