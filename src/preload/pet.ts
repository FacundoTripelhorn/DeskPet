import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

// The layout can arrive before React subscribes, so the preload keeps the latest one.
let lastLayout: unknown;
const layoutListeners = new Set<(layout: unknown) => void>();
ipcRenderer.on("deskpet:pet-layout", (_event: IpcRendererEvent, layout: unknown) => {
  lastLayout = layout;
  for (const listener of layoutListeners) listener(layout);
});

// Main asks for the composer's focus only after an explicit gesture (the global Quick Bubble
// shortcut or the tray's Quick Chat). The request carries no data. A window created by that
// gesture can get it before React subscribes, so one request waits for the first listener.
let focusPending = false;
const focusListeners = new Set<() => void>();
ipcRenderer.on("deskpet:focus-quick-composer", () => {
  if (focusListeners.size === 0) focusPending = true;
  for (const listener of focusListeners) listener();
});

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
    focusListeners.add(callback);
    if (focusPending) {
      focusPending = false;
      // Not inside the caller's own subscribe (a React effect), where the page cannot commit
      // the request synchronously; right after it instead.
      queueMicrotask(() => {
        if (focusListeners.has(callback)) callback();
      });
    }
    return () => focusListeners.delete(callback);
  },
  openPanel: () => ipcRenderer.invoke("deskpet:open-panel"),
  closePanel: () => ipcRenderer.invoke("deskpet:pet-close-panel"),
  // Quick Bubble: show or hide it, send into the one conversation, or stop the running turn.
  // Each call carries only the fields below; the main process validates them again.
  setQuickBubble: (open: boolean) => ipcRenderer.invoke("deskpet:set-quick-bubble", { open: open === true }),
  sendPrompt: (payload: { text?: unknown }) => ipcRenderer.invoke("deskpet:quick-send", { text: payload?.text }),
  cancel: () => ipcRenderer.invoke("deskpet:quick-cancel"),
  setPassthrough: (passthrough: boolean) => {
    ipcRenderer.send("deskpet:set-passthrough", passthrough === true);
  },
  movePet: (position: { x?: unknown; y?: unknown }) => ipcRenderer.invoke("deskpet:move-pet", {
    x: position?.x,
    y: position?.y,
  }),
});
