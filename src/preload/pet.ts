import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

// The layout can arrive before React subscribes, so the preload keeps the latest one.
let lastLayout: unknown;
const layoutListeners = new Set<(layout: unknown) => void>();
ipcRenderer.on("deskpet:pet-layout", (_event: IpcRendererEvent, layout: unknown) => {
  lastLayout = layout;
  for (const listener of layoutListeners) listener(layout);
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
  openPanel: () => ipcRenderer.invoke("deskpet:open-panel"),
  setPassthrough: (passthrough: boolean) => {
    ipcRenderer.send("deskpet:set-passthrough", passthrough === true);
  },
  movePet: (position: { x?: unknown; y?: unknown }) => ipcRenderer.invoke("deskpet:move-pet", {
    x: position?.x,
    y: position?.y,
  }),
});
