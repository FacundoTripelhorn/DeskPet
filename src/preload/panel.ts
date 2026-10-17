import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

contextBridge.exposeInMainWorld("deskpetPanel", {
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
  refreshStatus: () => ipcRenderer.invoke("deskpet:refresh-status"),
  pickDirectory: () => ipcRenderer.invoke("deskpet:pick-directory"),
  useGeneralChat: () => ipcRenderer.invoke("deskpet:use-general-chat"),
  newConversation: () => ipcRenderer.invoke("deskpet:new-conversation"),
  listConversations: () => ipcRenderer.invoke("deskpet:list-conversations"),
  selectConversation: (id: unknown) => ipcRenderer.invoke("deskpet:select-conversation", { id }),
  renameConversation: (id: unknown, title: unknown) => ipcRenderer.invoke("deskpet:rename-conversation", { id, title }),
  deleteConversation: (id: unknown) => ipcRenderer.invoke("deskpet:delete-conversation", { id }),
  sendPrompt: (payload: { text?: unknown }) => ipcRenderer.invoke("deskpet:send-prompt", { text: payload?.text }),
  cancel: () => ipcRenderer.invoke("deskpet:cancel"),
  closePanel: () => ipcRenderer.invoke("deskpet:close-panel", { open: false }),
  setDesktopPreviews: (enabled: boolean) => ipcRenderer.invoke("deskpet:set-desktop-previews", { enabled }),
  quit: () => ipcRenderer.invoke("deskpet:quit"),
});
