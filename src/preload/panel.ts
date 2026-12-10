import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import { IpcChannel } from "../desktop/ipc-channels.mjs";

// Main can open the panel before React subscribes, so hold the one-shot intent.
let openHistoryPending = false;
const historyListeners = new Set<() => void>();
ipcRenderer.on("deskpet:open-history", () => {
  if (historyListeners.size === 0) openHistoryPending = true;
  for (const callback of historyListeners) callback();
});

contextBridge.exposeInMainWorld("deskpetPanel", {
  // The Quick Bubble shortcut kept the panel because its composer holds unsent text (Issue #33).
  onKeepDraft: (callback: () => void) => {
    if (typeof callback !== "function") return () => undefined;
    const listener = () => callback();
    ipcRenderer.on("deskpet:keep-panel-draft", listener);
    return () => ipcRenderer.removeListener("deskpet:keep-panel-draft", listener);
  },
  // Issue #19: "Review" (tray, Quick Bubble, desktop) asks the panel to show the waiting card,
  // closing Settings or History on top of it. No data comes with it; it answers nothing.
  onShowRequest: (callback: () => void) => {
    if (typeof callback !== "function") return () => undefined;
    const listener = () => callback();
    ipcRenderer.on("deskpet:show-request", listener);
    return () => ipcRenderer.removeListener("deskpet:show-request", listener);
  },
  // Only whether unsent text exists, never the text, so main does not hide the panel over it.
  setDraftPresent: (present: boolean) => {
    ipcRenderer.send("deskpet:panel-draft", present === true);
  },
  getSnapshot: () => ipcRenderer.invoke("deskpet:get-snapshot"),
  onSnapshot: (callback: (snapshot: unknown) => void) => {
    if (typeof callback !== "function") return () => undefined;
    const listener = (_event: IpcRendererEvent, snapshot: unknown) => callback(snapshot);
    ipcRenderer.on("deskpet:snapshot", listener);
    return () => ipcRenderer.removeListener("deskpet:snapshot", listener);
  },
  onLayout: (callback: (layout: unknown) => void) => {
    if (typeof callback !== "function") return () => undefined;
    const listener = (_event: IpcRendererEvent, layout: unknown) => callback(layout);
    ipcRenderer.on("deskpet:panel-layout", listener);
    return () => ipcRenderer.removeListener("deskpet:panel-layout", listener);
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
  refreshStatus: () => ipcRenderer.invoke("deskpet:refresh-status"),
  pickDirectory: () => ipcRenderer.invoke("deskpet:pick-directory"),
  useGeneralChat: () => ipcRenderer.invoke("deskpet:use-general-chat"),
  switchProjectContext: () => ipcRenderer.invoke("deskpet:switch-project-context"),
  switchGeneralContext: () => ipcRenderer.invoke("deskpet:switch-general-context"),
  newConversation: () => ipcRenderer.invoke("deskpet:new-conversation"),
  listConversations: () => ipcRenderer.invoke("deskpet:list-conversations"),
  selectConversation: (id: unknown) => ipcRenderer.invoke("deskpet:select-conversation", { id }),
  continueConversation: (id: unknown) => ipcRenderer.invoke("deskpet:continue-conversation", { id }),
  renameConversation: (id: unknown, title: unknown) => ipcRenderer.invoke("deskpet:rename-conversation", { id, title }),
  deleteConversation: (id: unknown) => ipcRenderer.invoke("deskpet:delete-conversation", { id }),
  sendPrompt: (payload: { conversationId?: unknown; text?: unknown }) => ipcRenderer.invoke("deskpet:send-prompt", {
    conversationId: payload?.conversationId,
    text: payload?.text,
  }),
  cancel: (payload: { conversationId?: unknown }) => ipcRenderer.invoke("deskpet:cancel", { conversationId: payload?.conversationId }),
  removeQueued: (payload: { conversationId?: unknown; id?: unknown }) => ipcRenderer.invoke("deskpet:remove-queued", {
    conversationId: payload?.conversationId,
    id: payload?.id,
  }),
  endSession: (payload: { conversationId?: unknown; sessionId?: unknown; stopRunning?: unknown }) => ipcRenderer.invoke("deskpet:end-session", {
    conversationId: payload?.conversationId,
    sessionId: payload?.sessionId,
    stopRunning: payload?.stopRunning,
  }),
  dismissFailedStart: (payload: { conversationId?: unknown }) => ipcRenderer.invoke(IpcChannel.DISMISS_FAILED_START, { conversationId: payload?.conversationId }),
  reportApprovalsPresented: (payload: { conversationId?: unknown; requestIds?: unknown }) => {
    ipcRenderer.send("deskpet:approval-presented", {
      conversationId: payload?.conversationId,
      requestIds: payload?.requestIds,
    });
  },
  closePanel: () => ipcRenderer.invoke("deskpet:close-panel", { open: false }),
  setDesktopPreviews: (enabled: boolean) => ipcRenderer.invoke("deskpet:set-desktop-previews", { enabled }),
  // Unread replies (Issue #26): ids only. Whether the panel is focused is main's own check.
  markSeen: (payload: { conversationId?: unknown; messageIds?: unknown }) => ipcRenderer.invoke("deskpet:mark-seen", {
    conversationId: payload?.conversationId,
    messageIds: payload?.messageIds,
  }),
  // Issue #19: the answer to one waiting command request. Ids, the choice and the card's
  // fingerprint only; whether the panel is focused, and for how long, is main's own check.
  answerPermission: (payload: { conversationId?: unknown; requestId?: unknown; decision?: unknown; fingerprint?: unknown }) => ipcRenderer.invoke("deskpet:answer-permission", {
    conversationId: payload?.conversationId,
    requestId: payload?.requestId,
    decision: payload?.decision,
    fingerprint: payload?.fingerprint,
  }),
  markConversationRead: (id: unknown) => ipcRenderer.invoke("deskpet:mark-read", { id }),
  markAllRead: () => ipcRenderer.invoke("deskpet:mark-all-read"),
  dismissFirstRunHelp: () => ipcRenderer.invoke("deskpet:dismiss-first-run-help"),
  openInstallGuide: () => ipcRenderer.invoke("deskpet:open-install-guide"),
  quit: () => ipcRenderer.invoke("deskpet:quit"),
});
