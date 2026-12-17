import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import { IpcChannel } from "../desktop/ipc-channels.mjs";
import { createPendingSignal } from "./pending-signal.mjs";

// The layout can arrive before React subscribes, so the preload keeps the latest one.
let lastLayout: unknown;
const layoutListeners = new Set<(layout: unknown) => void>();
ipcRenderer.on(IpcChannel.PET_LAYOUT, (_event: IpcRendererEvent, layout: unknown) => {
  lastLayout = layout;
  for (const listener of layoutListeners) listener(layout);
});

// Main asks for the composer's focus only after an explicit gesture (the global Quick Bubble
// shortcut or the tray's Quick Chat). The request carries no data. It can arrive before React
// subscribes, so one request waits until a listener really receives it (see pending-signal.mjs).
const focusRequest = createPendingSignal();
ipcRenderer.on(IpcChannel.FOCUS_QUICK_COMPOSER, () => focusRequest.fire());

contextBridge.exposeInMainWorld("deskpetPet", {
  getSnapshot: () => ipcRenderer.invoke(IpcChannel.GET_SNAPSHOT),
  onSnapshot: (callback: (snapshot: unknown) => void) => {
    if (typeof callback !== "function") return () => undefined;
    const listener = (_event: IpcRendererEvent, snapshot: unknown) => callback(snapshot);
    ipcRenderer.on(IpcChannel.SNAPSHOT, listener);
    return () => ipcRenderer.removeListener(IpcChannel.SNAPSHOT, listener);
  },
  onLayout: (callback: (layout: unknown) => void) => {
    if (typeof callback !== "function") return () => undefined;
    const listener = (layout: unknown) => callback(layout);
    layoutListeners.add(listener);
    if (lastLayout !== undefined) listener(lastLayout);
    return () => layoutListeners.delete(listener);
  },
  onFocusComposer: (callback: () => void) => {
    if (typeof callback !== "function") return () => undefined;
    return focusRequest.subscribe(() => callback());
  },
  openPanel: () => ipcRenderer.invoke(IpcChannel.OPEN_PANEL),
  closePanel: () => ipcRenderer.invoke(IpcChannel.PET_CLOSE_PANEL),
  // Quick Bubble: show or hide it, send into the one conversation, or stop the running turn.
  // Each call carries only the fields below; the main process validates them again.
  setQuickBubble: (open: boolean) => ipcRenderer.invoke(IpcChannel.SET_QUICK_BUBBLE, { open: open === true }),
  sendPrompt: (payload: { conversationId?: unknown; text?: unknown }) => ipcRenderer.invoke(IpcChannel.QUICK_SEND, {
    conversationId: payload?.conversationId,
    text: payload?.text,
  }),
  cancel: (payload: { conversationId?: unknown }) => ipcRenderer.invoke(IpcChannel.QUICK_CANCEL, { conversationId: payload?.conversationId }),
  // Unread replies: ids only. Whether the window is focused is main's own check.
  markSeen: (payload: { conversationId?: unknown; messageIds?: unknown }) => ipcRenderer.invoke(IpcChannel.QUICK_MARK_SEEN, {
    conversationId: payload?.conversationId,
    messageIds: payload?.messageIds,
  }),
  openUnread: () => ipcRenderer.invoke(IpcChannel.OPEN_UNREAD),
  // Opens the panel on a waiting command request. The pet window cannot answer one.
  reviewRequest: () => ipcRenderer.invoke(IpcChannel.REVIEW_REQUEST),
  // Opens the panel's chat on the focused conversation's problem. It reconnects nothing.
  openProblem: () => ipcRenderer.invoke(IpcChannel.OPEN_PROBLEM),
  setPassthrough: (passthrough: boolean) => {
    ipcRenderer.send(IpcChannel.SET_PASSTHROUGH, passthrough === true);
  },
  movePet: (position: { x?: unknown; y?: unknown }) => ipcRenderer.invoke(IpcChannel.MOVE_PET, {
    x: position?.x,
    y: position?.y,
  }),
});
