import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import { createPendingSignal } from "./pending-signal.mjs";

// The layout can arrive before React subscribes, so the preload keeps the latest one.
let lastLayout: unknown;
const layoutListeners = new Set<(layout: unknown) => void>();
ipcRenderer.on("deskpet:pet-layout", (_event: IpcRendererEvent, layout: unknown) => {
  lastLayout = layout;
  for (const listener of layoutListeners) listener(layout);
});

// Main asks for the composer's focus only after an explicit gesture (the global Quick Bubble
// shortcut or the tray's Quick Chat). The request carries no data. It can arrive before React
// subscribes, so one request waits until a listener really receives it (see pending-signal.mjs).
const focusRequest = createPendingSignal();
ipcRenderer.on("deskpet:focus-quick-composer", () => focusRequest.fire());

contextBridge.exposeInMainWorld("deskpetPet", {
  getSnapshot: () => ipcRenderer.invoke("deskpet:get-snapshot"),
  onSnapshot: (callback: (snapshot: unknown) => void) => {
    if (typeof callback !== "function") return () => undefined;
    const listener = (_event: IpcRendererEvent, snapshot: unknown) => callback(snapshot);
    ipcRenderer.on("deskpet:snapshot", listener);
    return () => ipcRenderer.removeListener("deskpet:snapshot", listener);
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
  openPanel: () => ipcRenderer.invoke("deskpet:open-panel"),
  closePanel: () => ipcRenderer.invoke("deskpet:pet-close-panel"),
  // Quick Bubble: show or hide it, send into the one conversation, or stop the running turn.
  // Each call carries only the fields below; the main process validates them again.
  setQuickBubble: (open: boolean) => ipcRenderer.invoke("deskpet:set-quick-bubble", { open: open === true }),
  sendPrompt: (payload: { conversationId?: unknown; text?: unknown }) => ipcRenderer.invoke("deskpet:quick-send", {
    conversationId: payload?.conversationId,
    text: payload?.text,
  }),
  cancel: (payload: { conversationId?: unknown }) => ipcRenderer.invoke("deskpet:quick-cancel", { conversationId: payload?.conversationId }),
  // Unread replies (Issue #26): ids only. Whether the window is focused is main's own check.
  markSeen: (payload: { conversationId?: unknown; messageIds?: unknown }) => ipcRenderer.invoke("deskpet:quick-mark-seen", {
    conversationId: payload?.conversationId,
    messageIds: payload?.messageIds,
  }),
  openUnread: () => ipcRenderer.invoke("deskpet:open-unread"),
  // Issue #19: opens the panel on a waiting command request. The pet window cannot answer one.
  reviewRequest: () => ipcRenderer.invoke("deskpet:review-request"),
  setPassthrough: (passthrough: boolean) => {
    ipcRenderer.send("deskpet:set-passthrough", passthrough === true);
  },
  movePet: (position: { x?: unknown; y?: unknown }) => ipcRenderer.invoke("deskpet:move-pet", {
    x: position?.x,
    y: position?.y,
  }),
});
