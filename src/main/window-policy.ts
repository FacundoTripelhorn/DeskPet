import { session } from "electron";

/**
 * How DeskPet's windows sit on the desktop and what their pages may load: the always-on-top level
 * and the content security policies. Read once at start; nothing here touches a window.
 */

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

export const TOPMOST_LEVEL = chooseTopmostLevel();
export const DEBUG_ZORDER = process.env.DESKPET_DEBUG_ZORDER === "1";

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

/** The policy every DeskPet page gets: the dev one allows the Vite server and its eval. */
export function contentSecurityPolicy(dev: boolean): string {
  return dev ? DEV_CSP : PROD_CSP;
}

/** Pages may not ask for any permission, and every response carries DeskPet's content security policy. */
export function installSessionPolicy(dev: boolean): void {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => {
    callback(false);
  });
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const headers = { ...details.responseHeaders };
    headers["Content-Security-Policy"] = [contentSecurityPolicy(dev)];
    callback({ responseHeaders: headers });
  });
}
