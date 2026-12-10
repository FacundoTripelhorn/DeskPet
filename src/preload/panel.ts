import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import { IpcChannel } from "../desktop/ipc-channels.mjs";

// Main can open the panel before React subscribes, so hold the one-shot intent.
let openHistoryPending = false;
const historyListeners = new Set<() => void>();
ipcRenderer.on(IpcChannel.OPEN_HISTORY, () => {
  if (historyListeners.size === 0) openHistoryPending = true;
  for (const callback of historyListeners) callback();
});

contextBridge.exposeInMainWorld("deskpetPanel", {
  // The Quick Bubble shortcut kept the panel because its composer holds unsent text (Issue #33).
  onKeepDraft: (callback: () => void) => {
    if (typeof callback !== "function") return () => undefined;
    const listener = () => callback();
    ipcRenderer.on(IpcChannel.KEEP_PANEL_DRAFT, listener);
    return () => ipcRenderer.removeListener(IpcChannel.KEEP_PANEL_DRAFT, listener);
  },
  // Issue #19: "Review" (tray, Quick Bubble, desktop) asks the panel to show the waiting card,
  // closing Settings or History on top of it. No data comes with it; it answers nothing.
  onShowRequest: (callback: () => void) => {
    if (typeof callback !== "function") return () => undefined;
    const listener = () => callback();
    ipcRenderer.on(IpcChannel.SHOW_REQUEST, listener);
    return () => ipcRenderer.removeListener(IpcChannel.SHOW_REQUEST, listener);
  },
  // Only whether unsent text exists, never the text, so main does not hide the panel over it.
  setDraftPresent: (present: boolean) => {
    ipcRenderer.send(IpcChannel.PANEL_DRAFT, present === true);
  },
  getSnapshot: () => ipcRenderer.invoke(IpcChannel.GET_SNAPSHOT),
  onSnapshot: (callback: (snapshot: unknown) => void) => {
    if (typeof callback !== "function") return () => undefined;
    const listener = (_event: IpcRendererEvent, snapshot: unknown) => callback(snapshot);
    ipcRenderer.on(IpcChannel.SNAPSHOT, listener);
    return () => ipcRenderer.removeListener(IpcChannel.SNAPSHOT, listener);
  },
  onLayout: (callback: (layout: unknown) => void) => {
    if (typeof callback !== "function") return () => undefined;
    const listener = (_event: IpcRendererEvent, layout: unknown) => callback(layout);
    ipcRenderer.on(IpcChannel.PANEL_LAYOUT, listener);
    return () => ipcRenderer.removeListener(IpcChannel.PANEL_LAYOUT, listener);
  },
  onOpenHistory: (callback: () => void) => {
    if (typeof callback !== "function") return () => undefined;
    historyListeners.add(callback);
    if (openHistoryPending) {
      openHistoryPending = false;
      callback();
    }
    return () => historyListeners.delete(callback);
  },
  refreshStatus: () => ipcRenderer.invoke(IpcChannel.REFRESH_STATUS),
  pickDirectory: () => ipcRenderer.invoke(IpcChannel.PICK_DIRECTORY),
  useGeneralChat: () => ipcRenderer.invoke(IpcChannel.USE_GENERAL_CHAT),
  switchProjectContext: () => ipcRenderer.invoke(IpcChannel.SWITCH_PROJECT_CONTEXT),
  switchGeneralContext: () => ipcRenderer.invoke(IpcChannel.SWITCH_GENERAL_CONTEXT),
  newConversation: () => ipcRenderer.invoke(IpcChannel.NEW_CONVERSATION),
  listConversations: () => ipcRenderer.invoke(IpcChannel.LIST_CONVERSATIONS),
  selectConversation: (id: unknown) => ipcRenderer.invoke(IpcChannel.SELECT_CONVERSATION, { id }),
  continueConversation: (id: unknown) => ipcRenderer.invoke(IpcChannel.CONTINUE_CONVERSATION, { id }),
  renameConversation: (id: unknown, title: unknown) => ipcRenderer.invoke(IpcChannel.RENAME_CONVERSATION, { id, title }),
  deleteConversation: (id: unknown) => ipcRenderer.invoke(IpcChannel.DELETE_CONVERSATION, { id }),
  sendPrompt: (payload: { conversationId?: unknown; text?: unknown }) => ipcRenderer.invoke(IpcChannel.SEND_PROMPT, {
    conversationId: payload?.conversationId,
    text: payload?.text,
  }),
  cancel: (payload: { conversationId?: unknown }) => ipcRenderer.invoke(IpcChannel.CANCEL, { conversationId: payload?.conversationId }),
  removeQueued: (payload: { conversationId?: unknown; id?: unknown }) => ipcRenderer.invoke(IpcChannel.REMOVE_QUEUED, {
    conversationId: payload?.conversationId,
    id: payload?.id,
  }),
  endSession: (payload: { conversationId?: unknown; sessionId?: unknown; stopRunning?: unknown }) => ipcRenderer.invoke(IpcChannel.END_SESSION, {
    conversationId: payload?.conversationId,
    sessionId: payload?.sessionId,
    stopRunning: payload?.stopRunning,
  }),
  dismissFailedStart: (payload: { conversationId?: unknown }) => ipcRenderer.invoke(IpcChannel.DISMISS_FAILED_START, { conversationId: payload?.conversationId }),
  reportApprovalsPresented: (payload: { conversationId?: unknown; requestIds?: unknown }) => {
    ipcRenderer.send(IpcChannel.APPROVAL_PRESENTED, {
      conversationId: payload?.conversationId,
      requestIds: payload?.requestIds,
    });
  },
  closePanel: () => ipcRenderer.invoke(IpcChannel.CLOSE_PANEL, { open: false }),
  setDesktopPreviews: (enabled: boolean) => ipcRenderer.invoke(IpcChannel.SET_DESKTOP_PREVIEWS, { enabled }),
  // Unread replies (Issue #26): ids only. Whether the panel is focused is main's own check.
  markSeen: (payload: { conversationId?: unknown; messageIds?: unknown }) => ipcRenderer.invoke(IpcChannel.MARK_SEEN, {
    conversationId: payload?.conversationId,
    messageIds: payload?.messageIds,
  }),
  // Issue #19: the answer to one waiting command request. Ids, the choice and the card's
  // fingerprint only; whether the panel is focused, and for how long, is main's own check.
  answerPermission: (payload: { conversationId?: unknown; requestId?: unknown; decision?: unknown; fingerprint?: unknown }) => ipcRenderer.invoke(IpcChannel.ANSWER_PERMISSION, {
    conversationId: payload?.conversationId,
    requestId: payload?.requestId,
    decision: payload?.decision,
    fingerprint: payload?.fingerprint,
  }),
  markConversationRead: (id: unknown) => ipcRenderer.invoke(IpcChannel.MARK_READ, { id }),
  markAllRead: () => ipcRenderer.invoke(IpcChannel.MARK_ALL_READ),
  dismissFirstRunHelp: () => ipcRenderer.invoke(IpcChannel.DISMISS_FIRST_RUN_HELP),
  openInstallGuide: () => ipcRenderer.invoke(IpcChannel.OPEN_INSTALL_GUIDE),
  quit: () => ipcRenderer.invoke(IpcChannel.QUIT),
});
