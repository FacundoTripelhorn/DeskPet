import { app, BrowserWindow, dialog, ipcMain, screen, session, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from "electron";
import path from "node:path";
import { DeskPetController } from "../app/controller.mjs";
import { dispatchIpc } from "../app/ipc.mjs";
import { FRAME_HEIGHT, FRAME_WIDTH } from "../pet/catalog.mjs";
import type { Snapshot } from "../renderer/types";

const DEV_URL = "http://127.0.0.1:5173/";
const PET_WIDTH = FRAME_WIDTH + 16;
const PET_HEIGHT = FRAME_HEIGHT + 16;
const PET_BUBBLE_WIDTH = Math.max(PET_WIDTH, 280);
const PET_BUBBLE_HEIGHT = FRAME_HEIGHT + 108;
const PANEL_WIDTH = 380;
const PANEL_HEIGHT = 560;

const DEV_CSP = [
  "default-src 'self' http://127.0.0.1:5173",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' http://127.0.0.1:5173",
  "style-src 'self' 'unsafe-inline' http://127.0.0.1:5173",
  "img-src 'self' data: http://127.0.0.1:5173",
  "connect-src 'self' ws://127.0.0.1:5173 http://127.0.0.1:5173",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

const PROD_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

const here = __dirname;
const isDev = process.env.DESKPET_DEV === "1";

const controller = new DeskPetController();
let petWindow: BrowserWindow | null = null;
let panelWindow: BrowserWindow | null = null;
let quitting = false;

function isTrustedUrl(url: string): boolean {
  if (isDev) return url.startsWith(DEV_URL);
  try {
    const parsed = new URL(url);
    return parsed.protocol === "file:"
      && (parsed.pathname.endsWith("/pet.html") || parsed.pathname.endsWith("/panel.html"));
  } catch {
    return false;
  }
}

function assertTrusted(event: IpcMainInvokeEvent | IpcMainEvent): void {
  const url = event.senderFrame?.url ?? "";
  if (!isTrustedUrl(url)) throw new Error("Untrusted sender.");
}

function assertSender(event: IpcMainInvokeEvent | IpcMainEvent, allowed: Array<BrowserWindow | null>): void {
  assertTrusted(event);
  if (!allowed.some((win) => win && !win.isDestroyed() && event.sender === win.webContents)) {
    throw new Error("Untrusted window.");
  }
}

function publicError(error: unknown): string {
  const message = error instanceof Error ? error.message : "DeskPet could not complete that action.";
  return message.replace(/\s+/g, " ").slice(0, 500);
}

function fitPetWindow(snapshot: Snapshot): boolean {
  if (!petWindow || petWindow.isDestroyed()) return false;
  const bubble = Boolean(snapshot.speechPreview?.text);
  const width = bubble ? PET_BUBBLE_WIDTH : PET_WIDTH;
  const height = bubble ? PET_BUBBLE_HEIGHT : PET_HEIGHT;
  const bounds = petWindow.getBounds();
  if (bounds.width === width && bounds.height === height) return false;
  const right = bounds.x + bounds.width;
  const bottom = bounds.y + bounds.height;
  const next = {
    x: Math.round(right - width),
    y: Math.round(bottom - height),
    width,
    height,
  };
  petWindow.setBounds(next);
  controller.notePetOrigin({ x: next.x, y: next.y });
  if (panelWindow && !panelWindow.isDestroyed() && panelWindow.isVisible()) placePanel();
  return true;
}

function broadcast(snapshot: Snapshot): void {
  const adjusted = fitPetWindow(snapshot);
  const outgoing = adjusted ? controller.snapshot() : snapshot;
  for (const win of [petWindow, panelWindow]) {
    if (!win || win.isDestroyed()) continue;
    try {
      win.webContents.send("deskpet:snapshot", outgoing);
    } catch {
      // The page can still ask for a snapshot after it loads.
    }
  }
}

controller.subscribe((snapshot: Snapshot) => broadcast(snapshot));

function preloadPath(name: "preload-pet.cjs" | "preload-panel.cjs"): string {
  return path.join(here, name);
}

function rendererTarget(page: "pet" | "panel"): { url?: string; file?: string } {
  if (isDev) return { url: `${DEV_URL}${page}.html` };
  return { file: path.join(here, "renderer", `${page}.html`) };
}

async function loadPage(win: BrowserWindow, page: "pet" | "panel"): Promise<void> {
  const target = rendererTarget(page);
  if (target.url) await win.loadURL(target.url);
  else if (target.file) await win.loadFile(target.file);
}

function placePet(): { x: number; y: number } {
  const area = screen.getPrimaryDisplay().workArea;
  return {
    x: Math.round(area.x + area.width - PET_WIDTH - 36),
    y: Math.round(area.y + area.height - PET_HEIGHT - 36),
  };
}

function placePanel(): void {
  if (!petWindow || !panelWindow || petWindow.isDestroyed() || panelWindow.isDestroyed()) return;
  const petBounds = petWindow.getBounds();
  const area = screen.getDisplayNearestPoint({ x: petBounds.x, y: petBounds.y }).workArea;
  const width = PANEL_WIDTH;
  const height = Math.min(PANEL_HEIGHT, Math.max(420, area.height - 16));
  let x = petBounds.x + petBounds.width + 10;
  let y = Math.min(petBounds.y, area.y + area.height - height);
  if (y < area.y) y = area.y;
  if (x + width > area.x + area.width) x = petBounds.x - width - 10;
  if (x < area.x) x = area.x;
  if (y + height > area.y + area.height) y = Math.max(area.y, area.y + area.height - height);
  panelWindow.setBounds({ x: Math.round(x), y: Math.round(y), width, height });
}

function showPanel(): void {
  if (!panelWindow || panelWindow.isDestroyed()) return;
  placePanel();
  panelWindow.show();
  panelWindow.focus();
}

function wireContents(contents: WebContents): void {
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event, url) => {
    if (!isTrustedUrl(url)) event.preventDefault();
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
}

function createPetWindow(): BrowserWindow {
  const origin = placePet();
  const win = new BrowserWindow({
    x: origin.x,
    y: origin.y,
    width: PET_WIDTH,
    height: PET_HEIGHT,
    show: false,
    transparent: true,
    frame: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    backgroundColor: "#00000000",
    title: "Dinosaurio",
    webPreferences: {
      preload: preloadPath("preload-pet.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });
  win.setAlwaysOnTop(true, "floating");
  wireContents(win.webContents);
  win.once("ready-to-show", () => {
    if (win.isDestroyed()) return;
    win.setIgnoreMouseEvents(true, { forward: true });
    win.showInactive();
  });
  win.webContents.on("did-finish-load", () => {
    if (!win.isDestroyed()) win.webContents.send("deskpet:snapshot", controller.snapshot());
  });
  win.on("close", (event) => {
    if (quitting) return;
    event.preventDefault();
    void quitApp();
  });
  return win;
}

function createPanelWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: PANEL_WIDTH,
    height: PANEL_HEIGHT,
    show: false,
    transparent: true,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    backgroundColor: "#00000000",
    title: "DeskPet",
    webPreferences: {
      preload: preloadPath("preload-panel.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });
  win.setAlwaysOnTop(true, "floating");
  wireContents(win.webContents);
  win.webContents.on("did-finish-load", () => {
    if (!win.isDestroyed()) win.webContents.send("deskpet:snapshot", controller.snapshot());
  });
  win.on("close", (event) => {
    if (quitting) return;
    event.preventDefault();
    win.hide();
    controller.setPanelOpen(false);
  });
  return win;
}

async function chooseDirectory(): Promise<string | null> {
  const options = {
    title: "Choose a project folder",
    properties: ["openDirectory", "dontAddToRecent"] as Array<"openDirectory" | "dontAddToRecent">,
  };
  const parent = panelWindow && !panelWindow.isDestroyed() && panelWindow.isVisible()
    ? panelWindow
    : petWindow && !petWindow.isDestroyed()
      ? petWindow
      : null;
  const result = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options);
  if (result.canceled || result.filePaths.length !== 1) return null;
  return result.filePaths[0] ?? null;
}

function installPassthrough(): void {
  ipcMain.on("deskpet:set-passthrough", (event, passthrough: unknown) => {
    try {
      assertSender(event, [petWindow]);
      if (typeof passthrough !== "boolean" || !petWindow || petWindow.isDestroyed()) return;
      petWindow.setIgnoreMouseEvents(passthrough, { forward: true });
    } catch {
      // Untrusted senders are ignored. This does not touch the session.
    }
  });
}

function installHandlers(): void {
  const routes: Array<{
    channel: string;
    windows: () => Array<BrowserWindow | null>;
    run: (payload: unknown) => Promise<Snapshot>;
    after?: (snapshot: Snapshot) => void;
  }> = [
    {
      channel: "deskpet:get-snapshot",
      windows: () => [petWindow, panelWindow],
      run: (payload) => dispatchIpc(controller, "get-snapshot", payload),
    },
    {
      channel: "deskpet:refresh-status",
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, "refresh-status", payload),
    },
    {
      channel: "deskpet:pick-directory",
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, "pick-directory", payload, { chooseDirectory }),
    },
    {
      channel: "deskpet:create-session",
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, "create-session", payload),
    },
    {
      channel: "deskpet:send-prompt",
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, "send-prompt", payload),
    },
    {
      channel: "deskpet:cancel",
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, "cancel", payload),
    },
    {
      channel: "deskpet:close-panel",
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, "set-panel-open", payload),
      after: (snapshot) => {
        if (!snapshot.panelOpen) panelWindow?.hide();
      },
    },
    {
      channel: "deskpet:set-desktop-previews",
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, "set-desktop-previews", payload),
    },
    {
      channel: "deskpet:open-panel",
      windows: () => [petWindow],
      run: () => dispatchIpc(controller, "set-panel-open", { open: true }),
      after: () => showPanel(),
    },
    {
      channel: "deskpet:move-pet",
      windows: () => [petWindow],
      run: (payload) => dispatchIpc(controller, "move-pet", payload),
      after: (snapshot) => {
        if (!petWindow || petWindow.isDestroyed() || !snapshot.petPosition) return;
        petWindow.setPosition(snapshot.petPosition.x, snapshot.petPosition.y);
        if (panelWindow && !panelWindow.isDestroyed() && panelWindow.isVisible()) placePanel();
      },
    },
    {
      channel: "deskpet:quit",
      windows: () => [panelWindow],
      run: async (payload) => {
        assertQuitPayload(payload);
        void quitApp();
        return controller.snapshot();
      },
    },
  ];

  for (const route of routes) {
    ipcMain.handle(route.channel, async (event, payload) => {
      try {
        assertSender(event, route.windows());
        const snapshot = await route.run(payload);
        route.after?.(snapshot);
        return { ok: true, snapshot };
      } catch (error) {
        const message = publicError(error);
        console.error(`DeskPet IPC failed: ${message}`);
        return { ok: false, error: message };
      }
    });
  }

}

function assertQuitPayload(payload: unknown): void {
  if (payload != null) throw new Error("This action does not accept input.");
}

async function quitApp(): Promise<void> {
  if (quitting) return;
  quitting = true;
  try {
    await controller.shutdown();
  } finally {
    app.quit();
  }
}

function installSessionPolicy(): void {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => {
    callback(false);
  });
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const headers = { ...details.responseHeaders };
    headers["Content-Security-Policy"] = [isDev ? DEV_CSP : PROD_CSP];
    callback({ responseHeaders: headers });
  });
}

async function start(): Promise<void> {
  if (process.platform === "win32") app.setAppUserModelId("com.deskpet.app");
  installSessionPolicy();
  installPassthrough();
  installHandlers();
  petWindow = createPetWindow();
  panelWindow = createPanelWindow();
  const bounds = petWindow.getBounds();
  controller.movePet({ x: bounds.x, y: bounds.y });
  await Promise.all([loadPage(petWindow, "pet"), loadPage(panelWindow, "panel")]);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!petWindow || petWindow.isDestroyed()) return;
    if (!petWindow.isVisible()) petWindow.showInactive();
    petWindow.focus();
    if (controller.snapshot().panelOpen) showPanel();
  });
  app.on("before-quit", (event) => {
    if (quitting) return;
    event.preventDefault();
    void quitApp();
  });
  app.on("window-all-closed", () => {
    if (!quitting) void quitApp();
  });
  app.whenReady().then(() => start()).catch((error: unknown) => {
    console.error(publicError(error));
    void quitApp();
  });
}
