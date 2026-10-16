import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

contextBridge.exposeInMainWorld("deskpetPet", {
  getSnapshot: () => ipcRenderer.invoke("deskpet:get-snapshot"),
  onSnapshot: (callback: (snapshot: unknown) => void) => {
    if (typeof callback !== "function") return () => undefined;
    const listener = (_event: IpcRendererEvent, snapshot: unknown) => callback(snapshot);
    ipcRenderer.on("deskpet:snapshot", listener);
    return () => ipcRenderer.removeListener("deskpet:snapshot", listener);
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
