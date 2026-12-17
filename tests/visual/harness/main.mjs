/**
 * Test-only Electron entrypoint for the visual regression suite.
 *
 * It shows the real, built renderer (`dist/renderer/panel.html` and `pet.html`) behind the real,
 * built, sandboxed preloads (`dist/preload-panel.cjs` and `preload-pet.cjs`), and answers their
 * IPC with a fixture snapshot instead of a `DeskPetController`. Nothing here is imported by, or
 * bundled into, the shipping app: `scripts/bundle.mjs` only builds `src/`.
 *
 * What is the same as production (src/main/index.ts):
 * - the renderer bundle, both preloads and their `window.deskpetPanel` / `window.deskpetPet` API;
 * - `createRendererTrust` and the window-plus-entrypoint sender check on every channel;
 * - the content security policy, the denied permission requests, `window.open` and navigation;
 * - `contextIsolation`, `sandbox` and the other `webPreferences`;
 * - window sizes and the panel tail and Quick Bubble placement, from `src/desktop/window-layout.mjs`.
 *
 * What is different, on purpose:
 * - There is no controller, adapter, conversation store, tray, global shortcut or single-instance
 *   lock. This file imports nothing that can start `agent acp`, read a login or write history.
 * - Every IPC call is answered with the current fixture and recorded. None of them does anything.
 * - Windows are ordinary windows (not always-on-top, not click-through) at a fixed spot, so a
 *   failed run cannot leave a topmost window behind.
 * - Requests for anything outside `dist/renderer` are cancelled, so the suite cannot use a network.
 * - The profile must be a temporary folder created by the test run; otherwise it exits at once.
 *
 * Fixtures arrive through Playwright's main-process evaluation (the debugging connection of the
 * process the test itself started), which calls `globalThis.__deskpetVisualHarness`. The renderer
 * gets no new API: it receives fixtures on the production `deskpet:snapshot` channel.
 */
import { app, BrowserWindow, ipcMain, nativeTheme, session } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dockLayout } from "../../../src/desktop/dock-layout.mjs";
import { panelShellLayout, petLayout } from "../../../src/desktop/window-layout.mjs";
import { createRendererTrust, RENDERER_PAGES } from "../../../src/desktop/renderer-trust.mjs";
import {
  INVOKE_ROUTES,
  PANEL_SIZE,
  PROD_CSP,
  RENDERER_EVENTS,
  SEND_ROUTES,
  USER_DATA_PREFIX,
  WEB_PREFERENCES,
} from "./contract.mjs";

/** @typedef {import("../../../src/desktop/renderer-trust.mjs").RendererPage} RendererPage */
/** @typedef {{ x: number; y: number; width: number; height: number }} Rect */
/**
 * @typedef {{
 *   surface: RendererPage;
 *   snapshot: Record<string, unknown>;
 *   theme: "light" | "dark";
 *   workArea: Rect;
 *   cat: { x: number; y: number };
 *   docked?: boolean;
 * }} OpenOptions
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..", "..");
const dist = path.join(root, "dist");
const rendererDirectory = path.join(dist, "renderer");

/**
 * Where the windows are put: far outside any display. They are still shown and painted (the
 * captures come from the compositor, not from the screen), but they do not cover the desktop of
 * whoever runs the suite, and the real mouse cannot hover or click them and change a capture.
 */
const SCREEN_ORIGIN = { x: -20000, y: -20000 };
/** A run that lost its test runner must not stay on screen. Far longer than any test. */
const MAX_LIFETIME_MS = 5 * 60_000;

const rendererTrust = createRendererTrust({
  dev: false,
  rendererDirectory,
  windows: process.platform === "win32",
});

/** @type {Map<RendererPage, BrowserWindow>} */
const windows = new Map();
/** @type {Map<RendererPage, { panelShell?: unknown; petLayout?: unknown }>} */
const layouts = new Map();
/** @type {Array<{ channel: string; payload: unknown }>} */
const calls = [];
/** @type {string[]} */
const rejectedSenders = [];
/** @type {string[]} */
const blockedRequests = [];
/** @type {string[]} */
const problems = [];
/** @type {Record<string, unknown> | null} */
let snapshot = null;

/**
 * The profile folder, only if it is a `deskpet-visual-*` folder inside the OS temp folder.
 * The test run creates it and passes it as `--user-data-dir`; DeskPet's real profile
 * (`%APPDATA%\deskpet`) can never satisfy this.
 * @returns {string | null}
 */
function isolatedProfile() {
  try {
    const temp = fs.realpathSync.native(os.tmpdir());
    const profile = fs.realpathSync.native(app.getPath("userData"));
    const relative = path.relative(temp, profile);
    const inside = relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
    return inside && path.basename(profile).startsWith(USER_DATA_PREFIX) ? profile : null;
  } catch {
    return null;
  }
}

/** @param {unknown} value @returns {value is Rect} */
function isRect(value) {
  const rect = /** @type {Partial<Rect> | null} */ (value);
  return Boolean(rect) && [rect?.x, rect?.y, rect?.width, rect?.height].every((n) => typeof n === "number" && Number.isFinite(n));
}

/** Only the built renderer's own files may load. Everything else, including any network, is refused. */
function allowedRequest(/** @type {string} */ url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol === "devtools:") return true;
  if (parsed.protocol !== "file:") return false;
  try {
    const relative = path.relative(rendererDirectory, fileURLToPath(parsed));
    return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
  } catch {
    return false;
  }
}

function installSessionPolicy() {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => {
    callback(false);
  });
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    if (allowedRequest(details.url)) {
      callback({});
      return;
    }
    blockedRequests.push(details.url);
    callback({ cancel: true });
  });
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const headers = { ...details.responseHeaders };
    headers["Content-Security-Policy"] = [PROD_CSP];
    callback({ responseHeaders: headers });
  });
}

/**
 * The production sender check: the window allowed on this route, showing its own entrypoint.
 * @param {Electron.IpcMainInvokeEvent | Electron.IpcMainEvent} event
 * @param {readonly RendererPage[]} pages
 */
function assertSender(event, pages) {
  rendererTrust.assertSender(
    { sender: event.sender, frameUrl: event.senderFrame?.url ?? "" },
    pages.map((page) => {
      const win = windows.get(page);
      return win && !win.isDestroyed() ? { contents: win.webContents, page } : null;
    }),
  );
}

/** Every production channel is answered, recorded, and otherwise inert. */
function installHandlers() {
  for (const [channel, pages] of Object.entries(INVOKE_ROUTES)) {
    ipcMain.handle(channel, (event, payload) => {
      try {
        assertSender(event, pages);
      } catch {
        rejectedSenders.push(channel);
        return { ok: false, error: "Untrusted sender." };
      }
      calls.push({ channel, payload: payload ?? null });
      return { ok: true, snapshot };
    });
  }
  for (const [channel, pages] of Object.entries(SEND_ROUTES)) {
    ipcMain.on(channel, (event, payload) => {
      try {
        assertSender(event, pages);
      } catch {
        rejectedSenders.push(channel);
        return;
      }
      calls.push({ channel, payload: payload ?? null });
    });
  }
}

/** What main sends a page when it loads: the snapshot, then that window's layout. */
function present(/** @type {RendererPage} */ page) {
  const win = windows.get(page);
  if (!win || win.isDestroyed()) return;
  const layout = layouts.get(page);
  win.webContents.send(RENDERER_EVENTS.snapshot, snapshot);
  if (page === "panel" && layout?.panelShell) win.webContents.send(RENDERER_EVENTS.panelLayout, layout.panelShell);
  if (page === "pet" && layout?.petLayout) win.webContents.send(RENDERER_EVENTS.petLayout, layout.petLayout);
}

/**
 * @param {RendererPage} page
 * @param {{ width: number; height: number }} size
 */
function createWindow(page, size) {
  const win = new BrowserWindow({
    x: SCREEN_ORIGIN.x,
    y: SCREEN_ORIGIN.y,
    width: size.width,
    height: size.height,
    show: false,
    transparent: true,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    backgroundColor: "#00000000",
    title: page === "pet" ? "Dinosaurio (visual test)" : "DeskPet (visual test)",
    webPreferences: {
      preload: path.join(dist, `preload-${page}.cjs`),
      ...WEB_PREFERENCES,
    },
  });
  const contents = win.webContents;
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event, url) => {
    if (!rendererTrust.allowsNavigation(page, url)) event.preventDefault();
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.on("did-finish-load", () => present(page));
  contents.on("render-process-gone", (_event, details) => problems.push(`${page} renderer gone: ${details.reason}`));
  contents.on("did-fail-load", (_event, code, description) => problems.push(`${page} failed to load: ${code} ${description}`));
  // Shown without activation: the suite never needs to take the keyboard from another app.
  win.once("ready-to-show", () => {
    if (!win.isDestroyed()) win.showInactive();
  });
  win.on("closed", () => {
    if (windows.get(page) === win) windows.delete(page);
  });
  return win;
}

/**
 * Create one window for a production page and a fixture. `load` then shows the page in it.
 * @param {OpenOptions} options
 */
function open(options) {
  const { surface, theme, workArea, cat } = options;
  if (!RENDERER_PAGES.includes(surface)) throw new Error("Unknown surface.");
  if (theme !== "light" && theme !== "dark") throw new Error("Unknown theme.");
  if (!isRect(workArea) || !isRect({ ...cat, width: 0, height: 0 })) throw new Error("Invalid geometry.");
  if (!options.snapshot || typeof options.snapshot !== "object") throw new Error("A fixture snapshot is required.");
  if (windows.has(surface)) throw new Error(`The ${surface} window is already open.`);

  snapshot = options.snapshot;
  // The same switch a later theme setting would use (docs/interface.md, section 3).
  nativeTheme.themeSource = theme;

  /** @type {{ width: number; height: number }} */
  let size;
  if (surface === "panel" && options.docked === true) {
    // Docked as main docks it (src/main/panel-place.ts): the work area's edge, no tail.
    const docked = dockLayout(cat, workArea);
    size = { width: docked.panel.width, height: docked.panel.height };
    layouts.set("panel", { panelShell: { tail: null, docked: docked.edge } });
  } else if (surface === "panel") {
    const layout = panelShellLayout(cat, workArea, PANEL_SIZE);
    size = { width: layout.bounds.width, height: layout.bounds.height };
    layouts.set("panel", { panelShell: { tail: layout.tail, docked: null } });
  } else {
    // The options are the plain object main passes.
    const layout = petLayout(cat, {
      // The same two flags main derives from a snapshot before it lays the pet window out.
      bubble: Boolean(/** @type {{ text?: string } | null} */ (snapshot.speechPreview)?.text)
        || /** @type {{ desktop?: boolean } | null} */ (snapshot.needsYou)?.desktop === true,
      quick: snapshot.quickBubbleOpen === true,
      workArea,
    });
    size = { width: layout.bounds.width, height: layout.bounds.height };
    layouts.set("pet", { petLayout: { bubble: layout.bubble ? { ...layout.bubble } : null, quick: layout.quick ? { ...layout.quick } : null } });
  }

  const win = createWindow(surface, size);
  windows.set(surface, win);
  // A blank document first: it gives the test a page to configure before the renderer loads.
  void win.loadURL("about:blank").catch((error) => {
    problems.push(`${surface} blank page: ${error instanceof Error ? error.message : "failed"}`);
  });
  const content = win.getContentBounds();
  return {
    surface,
    url: rendererTrust.entryUrl(surface),
    requested: size,
    content: { width: content.width, height: content.height },
    layout: layouts.get(surface) ?? null,
  };
}

/**
 * Load the production page into a window `open` created. A separate step, so the test can pin
 * the page's clock and motion preference before any of the renderer's code runs.
 * @param {RendererPage} surface
 */
function load(surface) {
  const win = windows.get(surface);
  if (!win || win.isDestroyed()) throw new Error(`The ${surface} window is not open.`);
  void win.loadURL(rendererTrust.entryUrl(surface)).catch((error) => {
    problems.push(`${surface} loadURL: ${error instanceof Error ? error.message : "failed"}`);
  });
}

/** Replace the fixture and send it to every open window, as a controller change would. */
function setSnapshot(/** @type {Record<string, unknown>} */ next) {
  if (!next || typeof next !== "object") throw new Error("A fixture snapshot is required.");
  snapshot = next;
  for (const page of windows.keys()) present(page);
}

const profile = isolatedProfile();
if (!profile) {
  console.error("DeskPet visual harness: refusing to start outside a temporary deskpet-visual-* profile.");
  app.exit(2);
} else {
  app.setName("DeskPet Visual Harness");
  setTimeout(() => app.exit(3), MAX_LIFETIME_MS).unref();
  // The suite decides when the process ends; closing a window must not.
  app.on("window-all-closed", () => {});
  app.on("web-contents-created", (_event, contents) => {
    contents.on("will-attach-webview", (event) => event.preventDefault());
  });
  void app.whenReady().then(() => {
    installSessionPolicy();
    installHandlers();
    Object.defineProperty(globalThis, "__deskpetVisualHarness", {
      value: Object.freeze({
        open,
        load,
        setSnapshot,
        /** Send the snapshot and layout again, once the page's React tree has subscribed. */
        present: () => {
          for (const page of windows.keys()) present(page);
        },
        calls: () => calls.map((call) => ({ ...call })),
        state: () => ({
          profile,
          rejectedSenders: [...rejectedSenders],
          blockedRequests: [...blockedRequests],
          problems: [...problems],
          windows: [...windows.keys()],
        }),
      }),
    });
  });
}
