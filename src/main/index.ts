import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  screen,
  session,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type Rectangle,
  type WebContents,
} from "electron";
import { statSync } from "node:fs";
import path from "node:path";
import { DeskPetController } from "../app/controller.mjs";
import { SHIPPED_MAX_LIVE_SESSIONS } from "../app/session-limits.mjs";
import { CONVERSATIONS_FOLDER, ConversationStore } from "../app/conversation-store.mjs";
import { generalChatDirectory } from "../app/general-chat.mjs";
import { FIRST_RUN_FILE, FirstRunStore } from "../app/first-run-store.mjs";
import { PROCESS_LEDGER_FILE, ProcessOwnership } from "../app/process-ownership.mjs";
import { CURSOR_INSTALL_GUIDE_URL, IpcAction, dispatchIpc, publicError } from "../app/ipc.mjs";
import { panelShellLayout } from "../desktop/geometry.mjs";
import { PositionStore } from "../desktop/position-store.mjs";
import { PetPresence, watchTopmost } from "../desktop/presence.mjs";
import { IpcChannel } from "../desktop/ipc-channels.mjs";
import { createRendererTrust, type RendererPage } from "../desktop/renderer-trust.mjs";
import { createComposerFocusRequest, createQuickBubbleShortcut } from "../desktop/quick-bubble-shortcut.mjs";
import {
  DEFAULT_SUMMON_SHORTCUT,
  SUMMON_SHORTCUT_ENV,
  DEFAULT_HISTORY_SHORTCUT,
  HISTORY_SHORTCUT_ENV,
  DEFAULT_QUICK_BUBBLE_SHORTCUT,
  QUICK_BUBBLE_SHORTCUT_ENV,
  historyShortcutSetting,
  quickBubbleShortcutSetting,
  registerHistoryShortcut,
  registerQuickBubbleShortcut,
  registerSummonShortcut,
  shortcutLabel,
  summonShortcutSetting,
  unregisterSummonShortcut,
} from "../desktop/shortcut.mjs";
import { createDirectoryPicker } from "../desktop/directory-picker.mjs";
import type { PetLayout, Snapshot } from "../renderer/types";
import { createDeskPetTray, type DeskPetTray } from "./tray";

const DEV_URL = "http://127.0.0.1:5173/";
const PANEL_WIDTH = 380;
const PANEL_HEIGHT = 560;
const POSITION_FILE = "pet-position.json";

type TopmostLevel = "floating" | "torn-off-menu" | "modal-panel" | "main-menu" | "status" | "pop-up-menu" | "screen-saver";
const TOPMOST_LEVELS: ReadonlySet<string> = new Set<TopmostLevel>([
  "floating",
  "torn-off-menu",
  "modal-panel",
  "main-menu",
  "status",
  "pop-up-menu",
  "screen-saver",
]);

/**
 * On Windows, Electron maps every level except "normal" to the same HWND_TOPMOST
 * band. "floating" through "status" also re-insert the window right behind the
 * taskbar (Shell_TrayWnd) on setAlwaysOnTop and on every activation, which drops
 * it out of the topmost band whenever the taskbar is not topmost itself.
 * "pop-up-menu" is the first level without that step. It is not a higher band
 * on Windows. Other platforms keep "floating". DESKPET_TOPMOST_LEVEL overrides
 * this for side-by-side Windows checks.
 */
function chooseTopmostLevel(): TopmostLevel {
  const override = process.env.DESKPET_TOPMOST_LEVEL;
  if (override && TOPMOST_LEVELS.has(override)) return override as TopmostLevel;
  return process.platform === "win32" ? "pop-up-menu" : "floating";
}

const TOPMOST_LEVEL = chooseTopmostLevel();
const DEBUG_ZORDER = process.env.DESKPET_DEBUG_ZORDER === "1";

const DEV_CSP = [
  "default-src 'self' http://127.0.0.1:5173",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' http://127.0.0.1:5173",
  "style-src 'self' 'unsafe-inline' http://127.0.0.1:5173",
  "font-src 'self'",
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
  "font-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

const here = __dirname;
const isDev = process.env.DESKPET_DEV === "1";
// The only renderer URLs main loads, accepts IPC from, and lets a window navigate to (Issue #36).
const rendererTrust = createRendererTrust({
  dev: isDev,
  devOrigin: DEV_URL,
  rendererDirectory: path.join(here, "renderer"),
  windows: process.platform === "win32",
});
// Which page each of DeskPet's windows was created for. IPC is accepted only from a window that
// is still showing its own page.
const windowPages = new WeakMap<BrowserWindow, RendererPage>();

const conversationStore = new ConversationStore({
  directory: path.join(app.getPath("userData"), CONVERSATIONS_FOLDER),
  log: (message: string) => console.info(`DeskPet history: ${message}`),
});
const firstRunStore = new FirstRunStore({
  file: path.join(app.getPath("userData"), FIRST_RUN_FILE),
  log: (message: string) => console.info(`DeskPet first run: ${message}`),
});
// Issue #52: each `agent acp` runs under a small guard (agent-guard.cjs, run by this executable as
// Node) that ends it when DeskPet exits for any reason. DESKPET_AGENT_GUARD=off starts the agent
// directly; it is still recorded and swept at the next start.
const processOwnership = new ProcessOwnership({
  file: path.join(app.getPath("userData"), PROCESS_LEDGER_FILE),
  guard: process.env.DESKPET_AGENT_GUARD === "off"
    ? null
    : { runtime: process.execPath, script: path.join(here, "agent-guard.cjs"), runAsNode: true },
  log: (message: string) => console.info(`DeskPet processes: ${message}`),
});
const controller = new DeskPetController({
  generalChatDirectory: () => generalChatDirectory(app.getPath("userData")),
  conversationStore,
  firstRunStore,
  processOwnership,
  maxLiveSessions: SHIPPED_MAX_LIVE_SESSIONS,
  log: (message: string) => console.info(`DeskPet Cursor: ${message}`),
});
let petWindow: BrowserWindow | null = null;
let panelWindow: BrowserWindow | null = null;
let presence: PetPresence | null = null;
let tray: DeskPetTray | null = null;
let shortcutState: { registered: boolean; accelerator: string | null } | null = null;
let historyShortcutState: { registered: boolean; accelerator: string | null } | null = null;
let quickShortcutState: { registered: boolean; accelerator: string | null } | null = null;
let historyOpenPending = false;
/**
 * Whether the panel's composer holds unsent text. The panel reports a boolean only; the text
 * itself never leaves the panel. It decides whether the Quick Bubble shortcut may hide the panel.
 */
let panelDraftPresent = false;
let petTopmost: ReturnType<typeof watchTopmost> | null = null;
let panelTopmost: ReturnType<typeof watchTopmost> | null = null;
let quitting = false;

function presenceLog(message: string): void {
  console.info(`DeskPet presence: ${message}`);
}

/**
 * The sender must be one of `allowed` (window identity) and that window's frame must be on its own
 * exact entrypoint (see renderer-trust.mjs). Neither check replaces the other.
 */
function assertSender(event: IpcMainInvokeEvent | IpcMainEvent, allowed: Array<BrowserWindow | null>): void {
  rendererTrust.assertSender(
    { sender: event.sender, frameUrl: event.senderFrame?.url ?? "" },
    allowed.map((win) => {
      if (!win || win.isDestroyed()) return null;
      const page = windowPages.get(win);
      return page ? { contents: win.webContents, page } : null;
    }),
  );
}

function broadcast(snapshot: Snapshot): void {
  // Resizing for either bubble keeps the cat in place, so petPosition does not change.
  presence?.setBubbles({
    // Issue #19: the "Needs you" bubble uses the same room as a reply preview.
    preview: Boolean(snapshot.speechPreview?.text) || snapshot.needsYou?.desktop === true,
    quick: snapshot.quickBubbleOpen === true,
  });
  // The tray is the route to an unread reply even while Dinosaurio is hidden (Issue #26).
  tray?.setUnread((snapshot.unread?.total ?? 0) > 0);
  tray?.setNeedsYou((snapshot.approvals?.length ?? 0) > 0);
  for (const win of [petWindow, panelWindow]) {
    if (!win || win.isDestroyed()) continue;
    try {
      win.webContents.send(IpcChannel.SNAPSHOT, snapshot);
    } catch {
      // The page can still ask for a snapshot after it loads.
    }
  }
}

function sendPetLayout(layout: PetLayout): void {
  if (!petWindow || petWindow.isDestroyed()) return;
  try {
    petWindow.webContents.send(IpcChannel.PET_LAYOUT, layout);
  } catch {
    // The page asks for nothing; it gets the layout again on did-finish-load.
  }
}

controller.subscribe((snapshot: Snapshot) => broadcast(snapshot));

function preloadPath(name: "preload-pet.cjs" | "preload-panel.cjs"): string {
  return path.join(here, name);
}

async function loadPage(win: BrowserWindow, page: RendererPage): Promise<void> {
  // Built like the URL it is checked against, so unusual folder names (%, #, spaces) still match.
  await win.loadURL(rendererTrust.entryUrl(page));
}

function placePanel(): void {
  if (!presence || !panelWindow || panelWindow.isDestroyed()) return;
  const cat = presence.catPosition();
  const area = cat ? presence.displayFor(cat)?.workArea : null;
  if (!cat || !area) return;
  const layout = panelShellLayout(cat, area, { width: PANEL_WIDTH, height: PANEL_HEIGHT });
  panelWindow.setBounds(layout.bounds);
  // This is presentation-only, sent solely from main to the trusted panel.
  panelWindow.webContents.send(IpcChannel.PANEL_LAYOUT, layout.tail);
}

function placePanelIfVisible(): void {
  if (panelWindow && !panelWindow.isDestroyed() && panelWindow.isVisible()) placePanel();
}

function showPanel(): void {
  if (!panelWindow || panelWindow.isDestroyed()) return;
  placePanel();
  panelWindow.setAlwaysOnTop(true, TOPMOST_LEVEL);
  panelWindow.show();
  panelWindow.focus();
}

/**
 * The pet window is shown without focus. It takes focus only when the person opens the Quick Bubble
 * with a click, so typing works; closing hands it back. Best effort: Windows may keep the focus.
 */
function syncPetFocus(open: boolean): void {
  if (!petWindow || petWindow.isDestroyed()) return;
  try {
    if (open) petWindow.focus();
    else if (petWindow.isFocused()) petWindow.blur();
  } catch (error) {
    presenceLog(`Pet focus change failed: ${publicError(error)}`);
  }
}

/**
 * Whether a window can have shown anything to the person right now (Issue #26): it is on screen,
 * not minimized, and has the keyboard focus. Read from the real window when a "seen" report
 * arrives, never taken from the renderer. A window open in the background, behind another app,
 * hidden or minimized fails this, so its reports change nothing.
 */
/**
 * When the panel last became visible and focused (Issue #19), or NaN while it is not. Allow once
 * counts only after this has held for APPROVAL_ARM_MS, so a click or key meant for whatever had
 * the focus before cannot approve a request the moment the panel comes forward.
 */
let panelFocusedAt = Number.NaN;

function windowShowing(win: BrowserWindow | null): boolean {
  if (!win || win.isDestroyed()) return false;
  try {
    return win.isVisible() && !win.isMinimized() && win.isFocused();
  } catch {
    return false;
  }
}

/**
 * Main's composer-focus request to the pet page. A shortcut pressed while the page is not
 * loaded yet (startup, reload) is held until did-finish-load instead of being sent into a
 * page that cannot receive it, and is dropped if the bubble closed meanwhile.
 */
const composerFocus = createComposerFocusRequest({
  send: () => {
    if (!petWindow || petWindow.isDestroyed()) return;
    try {
      petWindow.webContents.send(IpcChannel.FOCUS_QUICK_COMPOSER);
    } catch {
      // The window is focused; a click on the bubble still focuses the box.
    }
  },
  isOpen: () => controller.snapshot().quickBubbleOpen === true,
});

/**
 * The global Quick Bubble shortcut (or its tray item) is an explicit gesture, like a click on
 * Dinosaurio, so it may take focus. Main focuses the pet window and asks the pet page to focus
 * the composer. This is the only main-to-pet focus request; snapshots never carry focus intent.
 */
function focusQuickComposer(): void {
  syncPetFocus(true);
  composerFocus.request();
}

/** The panel holds unsent text: keep it, bring it forward, and point at the draft. */
function keepPanelDraft(): void {
  showPanel();
  if (!panelWindow || panelWindow.isDestroyed()) return;
  try {
    panelWindow.webContents.send(IpcChannel.KEEP_PANEL_DRAFT);
  } catch {
    // The panel is shown and focused; its composer keeps the text either way.
  }
}

function wireContents(contents: WebContents, page: RendererPage): void {
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event, url) => {
    if (!rendererTrust.allowsNavigation(page, url)) event.preventDefault();
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
}

function createPetWindow(bounds: Rectangle): BrowserWindow {
  const win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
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
  win.setAlwaysOnTop(true, TOPMOST_LEVEL);
  windowPages.set(win, "pet");
  wireContents(win.webContents, "pet");
  win.once("ready-to-show", () => {
    if (win.isDestroyed()) return;
    win.setIgnoreMouseEvents(true, { forward: true });
    if (!presence?.isHidden()) win.showInactive();
  });
  // A new window has no page yet: hold focus requests until it has loaded.
  composerFocus.loading();
  win.webContents.on("did-start-loading", () => composerFocus.loading());
  win.webContents.on("render-process-gone", () => composerFocus.loading());
  win.webContents.on("did-finish-load", () => {
    if (win.isDestroyed()) return;
    presence?.resendLayout();
    win.webContents.send(IpcChannel.SNAPSHOT, controller.snapshot());
    // After the snapshot, so the page already knows the bubble is open.
    composerFocus.loaded();
  });
  win.on("close", (event) => {
    if (quitting) return;
    event.preventDefault();
    void quitApp();
  });
  petTopmost?.dispose();
  petTopmost = watchTopmost(win, { name: "Pet window", level: TOPMOST_LEVEL, log: presenceLog, debug: DEBUG_ZORDER });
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
  win.setAlwaysOnTop(true, TOPMOST_LEVEL);
  windowPages.set(win, "panel");
  wireContents(win.webContents, "panel");
  win.webContents.on("did-finish-load", () => {
    if (!win.isDestroyed()) {
      // A (re)loaded panel starts with an empty composer.
      panelDraftPresent = false;
      win.webContents.send(IpcChannel.SNAPSHOT, controller.snapshot());
      placePanel();
      if (historyOpenPending) notifyOpenHistory();
    }
  });
  win.on("close", (event) => {
    if (quitting) return;
    event.preventDefault();
    win.hide();
    controller.setPanelOpen(false);
  });
  win.on("focus", () => {
    panelFocusedAt = Date.now();
  });
  for (const lost of ["blur", "hide", "minimize"] as const) {
    win.on(lost as "blur", () => {
      panelFocusedAt = Number.NaN;
    });
  }
  panelTopmost?.dispose();
  panelTopmost = watchTopmost(win, { name: "Panel window", level: TOPMOST_LEVEL, log: presenceLog, debug: DEBUG_ZORDER });
  return win;
}

const directoryPicker = createDirectoryPicker({
  showOpenDialog: (options) => {
    const parent = panelWindow && !panelWindow.isDestroyed() && panelWindow.isVisible()
      ? panelWindow
      : petWindow && !petWindow.isDestroyed() ? petWindow : null;
    return parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options);
  },
  currentDirectory: () => controller.directoryForNewConversation(),
  homeDirectory: () => app.getPath("home"),
  // A folder that no longer exists is not offered as the starting point; other errors propagate.
  isDirectory: (candidate) => statSync(candidate, { throwIfNoEntry: false })?.isDirectory() === true,
});
const chooseDirectory = (): Promise<string | null> => directoryPicker.choose();

function installPassthrough(): void {
  ipcMain.on(IpcChannel.SET_PASSTHROUGH, (event, passthrough: unknown) => {
    try {
      assertSender(event, [petWindow]);
      if (typeof passthrough !== "boolean" || !petWindow || petWindow.isDestroyed()) return;
      petWindow.setIgnoreMouseEvents(passthrough, { forward: true });
      petTopmost?.check(passthrough ? "passthrough-on" : "passthrough-off");
    } catch {
      // Untrusted senders are ignored. This does not touch the session.
    }
  });
  // One boolean from the panel: does its composer hold unsent text? No text crosses this channel.
  ipcMain.on(IpcChannel.PANEL_DRAFT, (event, present: unknown) => {
    try {
      assertSender(event, [panelWindow]);
      if (typeof present !== "boolean") return;
      panelDraftPresent = present;
    } catch {
      // Untrusted senders are ignored.
    }
  });
  // Which approval cards are actually on screen. Ids only; main stamps the time (architecture §10.3).
  ipcMain.on(IpcChannel.APPROVAL_PRESENTED, (event, payload: unknown) => {
    try {
      assertSender(event, [panelWindow]);
      void dispatchIpc(controller, IpcAction.APPROVAL_PRESENTED, payload).catch(() => {});
    } catch {
      // Untrusted or malformed reports are ignored. They cannot allow anything.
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
      channel: IpcChannel.GET_SNAPSHOT,
      windows: () => [petWindow, panelWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.GET_SNAPSHOT, payload),
    },
    {
      channel: IpcChannel.REFRESH_STATUS,
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.REFRESH_STATUS, payload),
    },
    {
      channel: IpcChannel.PICK_DIRECTORY,
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.PICK_DIRECTORY, payload, { chooseDirectory }),
    },
    {
      channel: IpcChannel.USE_GENERAL_CHAT,
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.USE_GENERAL_CHAT, payload),
    },
    {
      channel: IpcChannel.SWITCH_PROJECT_CONTEXT,
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.SWITCH_PROJECT_CONTEXT, payload, { chooseDirectory }),
    },
    {
      channel: IpcChannel.SWITCH_GENERAL_CONTEXT,
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.SWITCH_GENERAL_CONTEXT, payload),
    },
    {
      channel: IpcChannel.NEW_CONVERSATION,
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.NEW_CONVERSATION, payload),
    },
    {
      channel: IpcChannel.LIST_CONVERSATIONS,
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.LIST_CONVERSATIONS, payload),
    },
    {
      channel: IpcChannel.SELECT_CONVERSATION,
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.SELECT_CONVERSATION, payload),
    },
    {
      channel: IpcChannel.CONTINUE_CONVERSATION,
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.CONTINUE_CONVERSATION, payload),
    },
    {
      channel: IpcChannel.RENAME_CONVERSATION,
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.RENAME_CONVERSATION, payload),
    },
    {
      channel: IpcChannel.DELETE_CONVERSATION,
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.DELETE_CONVERSATION, payload),
    },
    {
      channel: IpcChannel.SEND_PROMPT,
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.SEND_PROMPT, payload),
    },
    { channel: IpcChannel.CANCEL, windows: () => [panelWindow], run: (payload) => dispatchIpc(controller, IpcAction.CANCEL, payload) },
    { channel: IpcChannel.REMOVE_QUEUED, windows: () => [panelWindow], run: (payload) => dispatchIpc(controller, IpcAction.REMOVE_QUEUED, payload) },
    // Dismiss the Couldn't start conversation the panel shows: one id; it ends and cancels nothing.
    { channel: IpcChannel.DISMISS_FAILED_START, windows: () => [panelWindow], run: (payload) => dispatchIpc(controller, IpcAction.DISMISS_FAILED_START, payload) },
    {
      // End the conversation the panel is showing. Two ids and a boolean; no path or process handle.
      channel: IpcChannel.END_SESSION,
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.END_SESSION, payload),
    },
    {
      channel: IpcChannel.CLOSE_PANEL,
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.SET_PANEL_OPEN, payload),
      after: (snapshot) => {
        if (!snapshot.panelOpen) panelWindow?.hide();
      },
    },
    {
      channel: IpcChannel.SET_DESKTOP_PREVIEWS,
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.SET_DESKTOP_PREVIEWS, payload),
    },
    {
      // Issue #26: the panel says the end of these replies is on screen. Only the panel's own
      // window, and only while main sees it visible and focused, can make that count.
      channel: IpcChannel.MARK_SEEN,
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.MARK_SEEN, payload, { isFocused: () => windowShowing(panelWindow) }),
    },
    {
      // Issue #19: only the panel can answer a waiting command request. Allow once also needs the
      // panel visible and focused now, and focused for long enough, as main sees it.
      channel: IpcChannel.ANSWER_PERMISSION,
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.ANSWER_PERMISSION, payload, {
        isFocused: () => windowShowing(panelWindow),
        focusedSince: () => (windowShowing(panelWindow) ? panelFocusedAt : Number.NaN),
      }),
    },
    {
      channel: IpcChannel.MARK_READ,
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.MARK_CONVERSATION_READ, payload),
    },
    {
      channel: IpcChannel.MARK_ALL_READ,
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.MARK_ALL_READ, payload),
    },
    {
      channel: IpcChannel.DISMISS_FIRST_RUN_HELP,
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.DISMISS_FIRST_RUN_HELP, payload),
    },
    {
      channel: IpcChannel.OPEN_INSTALL_GUIDE,
      windows: () => [panelWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.OPEN_INSTALL_GUIDE, payload, {
        // The address is a constant. Nothing from the page can choose where the browser goes.
        openInstallGuide: () => shell.openExternal(CURSOR_INSTALL_GUIDE_URL),
        log: (message: string) => console.info(`DeskPet: ${message}`),
      }),
    },
    {
      channel: IpcChannel.OPEN_PANEL,
      windows: () => [petWindow],
      run: () => dispatchIpc(controller, IpcAction.SET_PANEL_OPEN, { open: true }),
      after: () => showPanel(),
    },
    {
      // A click on Dinosaurio while the panel is open closes it: the panel's own close, with no input.
      channel: IpcChannel.PET_CLOSE_PANEL,
      windows: () => [petWindow],
      run: () => dispatchIpc(controller, IpcAction.SET_PANEL_OPEN, { open: false }),
      after: (snapshot) => {
        if (!snapshot.panelOpen) panelWindow?.hide();
      },
    },
    {
      // Quick Bubble (Issue #17). Only the pet window may use these three, and only the
      // bubble's own visibility, send and stop are reachable. No session, path or command is.
      channel: IpcChannel.SET_QUICK_BUBBLE,
      windows: () => [petWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.SET_QUICK_BUBBLE, payload),
      after: (snapshot) => syncPetFocus(snapshot.quickBubbleOpen === true),
    },
    {
      channel: IpcChannel.QUICK_SEND,
      windows: () => [petWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.QUICK_SEND_PROMPT, payload),
    },
    {
      channel: IpcChannel.QUICK_CANCEL,
      windows: () => [petWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.QUICK_CANCEL, payload),
    },
    {
      // Issue #26: the open Quick Bubble shows these whole replies. Counts only while main sees
      // the pet window visible and focused; the bubble closes when it loses focus.
      channel: IpcChannel.QUICK_MARK_SEEN,
      windows: () => [petWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.QUICK_MARK_SEEN, payload, { isFocused: () => windowShowing(petWindow) }),
    },
    {
      // The bubble's "Open" for an unread reply: no input; opens the panel on the newest one.
      channel: IpcChannel.OPEN_UNREAD,
      windows: () => [petWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.OPEN_UNREAD, payload),
      after: () => showPanel(),
    },
    {
      // Issue #19: the bubble's and the pet's "Review" for a waiting command request. No input;
      // it only opens the panel on the active conversation. Answering happens on the panel's card.
      channel: IpcChannel.REVIEW_REQUEST,
      windows: () => [petWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.REVIEW_REQUEST, payload),
      after: () => {
        notifyShowRequest();
        showPanel();
      },
    },
    {
      channel: IpcChannel.MOVE_PET,
      windows: () => [petWindow],
      run: (payload) => dispatchIpc(controller, IpcAction.MOVE_PET, payload, {
        placePet: (position: { x: number; y: number }) => (presence ? presence.moveTo(position) : position),
      }),
    },
    {
      channel: IpcChannel.QUIT,
      windows: () => [panelWindow],
      run: async (payload) => {
        assertQuitPayload(payload);
        void quitApp();
        return controller.snapshot() as Snapshot; // The untyped controller infers context.kind as a string.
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
        const unsent = (error as { unsent?: unknown } | null)?.unsent === true;
        return { ok: false, error: message, unsent };
      }
    });
  }

}

function assertQuitPayload(payload: unknown): void {
  if (payload != null) throw new Error("This action does not accept input.");
}

async function ensurePetWindow(): Promise<BrowserWindow | null> {
  if (petWindow && !petWindow.isDestroyed()) return petWindow;
  const bounds = presence?.bounds();
  if (quitting || !bounds) return null;
  petWindow = createPetWindow(bounds);
  await loadPage(petWindow, "pet");
  return petWindow;
}

async function summonPet(source: string, activate = true): Promise<void> {
  if (quitting || !presence) return;
  try {
    await presence.summon({ source, activate });
  } catch (error) {
    presenceLog(`Summon failed (${source}): ${publicError(error)}`);
  }
}

function hidePet(source: string): void {
  if (quitting || !presence) return;
  presence.hide({ source });
}

async function toggleFromShortcut(): Promise<void> {
  if (quitting || !presence) return;
  try {
    await presence.toggle({ source: "shortcut" });
  } catch (error) {
    presenceLog(`Shortcut failed: ${publicError(error)}`);
  }
}

/** Hiding closes the panel and stops new previews; the session keeps running. */
function handleHiddenChange(hidden: boolean): void {
  if (hidden) {
    if (panelWindow && !panelWindow.isDestroyed() && panelWindow.isVisible()) panelWindow.hide();
    if (controller.snapshot().panelOpen) controller.setPanelOpen(false);
  }
  controller.setPetHidden(hidden);
  tray?.setHidden(hidden);
}

/** The tray's route to an unread reply (Issue #26), which works while Dinosaurio is hidden. */
async function openUnread(source: string): Promise<void> {
  await summonPet(source, false);
  if (quitting) return;
  try {
    await controller.openUnread();
  } catch (error) {
    presenceLog(`Opening the unread reply failed: ${publicError(error)}`);
    return;
  }
  showPanel();
}

/** Tray "Review Request" (Issue #19): the panel on the active conversation. It answers nothing. */
async function reviewRequest(source: string): Promise<void> {
  await summonPet(source, false);
  if (quitting) return;
  controller.reviewApprovals();
  notifyShowRequest();
  showPanel();
}

/** Issue #19: close Settings or History in the panel so the waiting card is what shows. */
function notifyShowRequest(): void {
  if (!panelWindow || panelWindow.isDestroyed()) return;
  try {
    panelWindow.webContents.send(IpcChannel.SHOW_REQUEST);
  } catch {
    // A panel that is still loading shows the conversation, and so the card, by default.
  }
}

async function openConversation(source: string): Promise<void> {
  await summonPet(source, false);
  if (quitting) return;
  controller.setPanelOpen(true);
  showPanel();
}

/** Send the intent to the trusted panel; preload buffers it until React subscribes. */
function notifyOpenHistory(): void {
  if (!panelWindow || panelWindow.isDestroyed()) return;
  if (panelWindow.webContents.isLoadingMainFrame()) {
    historyOpenPending = true;
    return;
  }
  historyOpenPending = false;
  panelWindow.webContents.send(IpcChannel.OPEN_HISTORY);
}

async function openHistoryFromShortcut(): Promise<void> {
  await openConversation("history-shortcut");
  if (!quitting) notifyOpenHistory();
}

/** Issue #33. Sequencing and race handling live in quick-bubble-shortcut.mjs; this supplies the effects. */
const quickBubbleShortcut = createQuickBubbleShortcut({
  state: () => {
    const snapshot = controller.snapshot();
    return {
      quickOpen: snapshot.quickBubbleOpen === true,
      panelOpen: snapshot.panelOpen === true,
      panelDraft: panelDraftPresent,
      petShown: presence?.shownAndReachable() ?? false,
    };
  },
  summon: async () => {
    if (quitting || !presence) return { ok: false };
    // Raise without activating; focus is requested only once the bubble is open.
    return presence.summon({ source: "quick-bubble-shortcut", activate: false });
  },
  setPanelOpen: (open: boolean) => {
    controller.setPanelOpen(open);
  },
  hidePanelWindow: () => {
    if (panelWindow && !panelWindow.isDestroyed() && panelWindow.isVisible()) panelWindow.hide();
  },
  setQuickOpen: (open: boolean) => controller.setQuickBubbleOpen(open).quickBubbleOpen === open,
  focusComposer: focusQuickComposer,
  releaseFocus: () => syncPetFocus(false),
  keepPanelDraft,
  isQuitting: () => quitting,
  log: presenceLog,
});

function resetPetPosition(): void {
  if (quitting || !presence) return;
  presence.reset();
  void summonPet("tray-reset");
}

function installShortcut(): void {
  const setting = summonShortcutSetting(process.env);
  if (setting.source === "invalid") {
    presenceLog(`${SUMMON_SHORTCUT_ENV} is not a usable accelerator; using ${DEFAULT_SUMMON_SHORTCUT}.`);
  }
  if (setting.source === "disabled") presenceLog("Summon shortcut is off. The tray icon still summons Dinosaurio.");
  shortcutState = registerSummonShortcut({
    globalShortcut,
    accelerator: setting.accelerator,
    onPress: () => void toggleFromShortcut(),
    log: presenceLog,
  });

  // Ctrl+K remains local to the panel: registering it globally would consume
  // common shortcuts in Cursor, browsers and every other application.
  const historySetting = historyShortcutSetting(process.env);
  if (historySetting.source === "invalid") {
    presenceLog(`${HISTORY_SHORTCUT_ENV} is not usable; using ${DEFAULT_HISTORY_SHORTCUT}.`);
  }
  if (historySetting.source === "disabled") presenceLog("Global History shortcut is off. The tray can still open the conversation.");
  historyShortcutState = registerHistoryShortcut({
    globalShortcut,
    accelerator: historySetting.accelerator,
    onPress: () => void openHistoryFromShortcut(),
    log: presenceLog,
  });

  // Registered last, and never over the summon or History chord, so it cannot shadow them.
  const quickSetting = quickBubbleShortcutSetting(process.env);
  if (quickSetting.source === "invalid") {
    presenceLog(`${QUICK_BUBBLE_SHORTCUT_ENV} is not usable; using ${DEFAULT_QUICK_BUBBLE_SHORTCUT}.`);
  }
  if (quickSetting.source === "disabled") presenceLog("Quick Bubble shortcut is off. Click Dinosaurio or use the tray's Quick Chat.");
  quickShortcutState = registerQuickBubbleShortcut({
    globalShortcut,
    accelerator: quickSetting.accelerator,
    reserved: [setting.accelerator, historySetting.accelerator].filter((item): item is string => Boolean(item)),
    onPress: () => void quickBubbleShortcut.press(),
    log: presenceLog,
  });
}

function installTray(): void {
  if (tray && !tray.tray.isDestroyed()) return;
  const accelerator = shortcutState?.registered ? shortcutState.accelerator : null;
  const quickAccelerator = quickShortcutState?.registered ? quickShortcutState.accelerator : null;
  try {
    tray = createDeskPetTray({
      summon: () => void summonPet("tray"),
      hide: () => hidePet("tray"),
      openQuickBubble: () => void quickBubbleShortcut.press({ mode: "open" }),
      openConversation: () => void openConversation("tray"),
      openUnread: () => void openUnread("tray-unread"),
      reviewRequest: () => void reviewRequest("tray-request"),
      markAllRead: () => {
        void controller.markAllRead().catch((error: unknown) => presenceLog(`Mark all as read failed: ${publicError(error)}`));
      },
      resetPosition: () => resetPetPosition(),
      quit: () => void quitApp(),
    }, {
      summon: { accelerator, label: shortcutLabel(accelerator) },
      quickBubble: { accelerator: quickAccelerator, label: shortcutLabel(quickAccelerator) },
    }, presence?.isHidden() ?? false);
    // History may have loaded before the tray existed; later snapshots keep it current.
    tray.setUnread((controller.snapshot().unread?.total ?? 0) > 0);
    tray.setNeedsYou((controller.snapshot().approvals?.length ?? 0) > 0);
  } catch (error) {
    tray = null;
    presenceLog(`Tray icon could not be created: ${publicError(error)}`);
  }
}

async function releaseDesktopPresence(): Promise<void> {
  quickBubbleShortcut.dispose();
  unregisterSummonShortcut(globalShortcut, shortcutState);
  unregisterSummonShortcut(globalShortcut, historyShortcutState);
  unregisterSummonShortcut(globalShortcut, quickShortcutState);
  shortcutState = null;
  historyShortcutState = null;
  quickShortcutState = null;
  tray?.destroy();
  tray = null;
  petTopmost?.dispose();
  panelTopmost?.dispose();
  const current = presence;
  presence = null;
  await current?.dispose();
}

async function quitApp(): Promise<void> {
  if (quitting) return;
  quitting = true;
  try {
    await releaseDesktopPresence();
  } catch (error) {
    presenceLog(`Cleanup failed: ${publicError(error)}`);
  }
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
  // First, and only once this instance holds the single-instance lock: end any Cursor process an
  // earlier run left behind. Every spawn, status check and Continue waits for it.
  void controller.startProcessRecovery();
  if (process.platform === "win32") app.setAppUserModelId("com.deskpet.app");
  installSessionPolicy();
  installPassthrough();
  installHandlers();
  // Reading History never starts Cursor; the snapshot updates when it is ready.
  void controller.loadHistory();
  // Reading the saved first-run choice never starts Cursor either.
  await controller.loadFirstRun();
  const store = new PositionStore({ file: path.join(app.getPath("userData"), POSITION_FILE), log: presenceLog });
  presence = new PetPresence({
    screen,
    store,
    topmostLevel: TOPMOST_LEVEL,
    getWindow: () => petWindow,
    ensureWindow: ensurePetWindow,
    sendLayout: sendPetLayout,
    onCatMoved: (cat: { x: number; y: number }) => controller.movePet(cat),
    afterLayout: placePanelIfVisible,
    onHiddenChange: (hidden: boolean) => handleHiddenChange(hidden),
    log: presenceLog,
  });
  const saved = await store.load();
  const bounds = presence.restore(saved.record);
  controller.setPetHidden(presence.isHidden());
  petWindow = createPetWindow(bounds);
  panelWindow = createPanelWindow();
  const cat = presence.catPosition();
  if (cat) controller.movePet(cat);
  presence.attach();
  presenceLog(`Always-on-top level ${TOPMOST_LEVEL}; saved position ${saved.status}; hidden=${presence.isHidden()}.`);
  installShortcut();
  installTray();
  if (presence.isHidden() && !tray && !shortcutState?.registered && !historyShortcutState?.registered && !quickShortcutState?.registered) {
    presence.forgetHidden("there is no tray icon or shortcut to bring him back");
  }
  await Promise.all([loadPage(petWindow, "pet"), loadPage(panelWindow, "panel")]);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    void summonPet("second-instance").then(() => {
      if (!quitting && controller.snapshot().panelOpen) showPanel();
    });
  });
  app.on("before-quit", (event) => {
    if (quitting) return;
    event.preventDefault();
    void quitApp();
  });
  app.on("will-quit", () => {
    try {
      globalShortcut.unregisterAll();
    } catch {
      // Nothing was registered.
    }
  });
  app.on("window-all-closed", () => {
    if (!quitting) void quitApp();
  });
  app.whenReady().then(() => start()).catch((error: unknown) => {
    console.error(publicError(error));
    void quitApp();
  });
}
