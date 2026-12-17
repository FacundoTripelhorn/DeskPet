/**
 * What the visual-test harness copies from the production main process (src/main/index.ts).
 *
 * The harness is a separate Electron entrypoint, so it cannot import these private constants.
 * They are restated here as plain data, and `harness-boundary.test.mjs` (part of `npm test`)
 * reads src/main/index.ts and the two production preloads and fails when any of them drifts.
 * Nothing in this file is loaded by the shipping application.
 */

/** @typedef {import("../../../src/desktop/renderer-trust.mjs").RendererPage} RendererPage */

/** The production content security policy for the built renderer (`PROD_CSP`). */
export const PROD_CSP = [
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

/** The security-relevant `webPreferences` both production windows use. */
export const WEB_PREFERENCES = Object.freeze({
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webSecurity: true,
  allowRunningInsecureContent: false,
  experimentalFeatures: false,
  backgroundThrottling: false,
  spellcheck: false,
});

/** `PANEL_WIDTH` and `PANEL_HEIGHT`: the size main asks `panelShellLayout` for. */
export const PANEL_SIZE = Object.freeze({ width: 380, height: 560 });

/**
 * Every `ipcMain.handle` route of the production app and the windows allowed to call it.
 * The harness answers each one with the current fixture and does nothing else.
 * @type {Readonly<Record<string, readonly RendererPage[]>>}
 */
export const INVOKE_ROUTES = Object.freeze({
  "deskpet:get-snapshot": ["pet", "panel"],
  "deskpet:refresh-status": ["panel"],
  "deskpet:pick-directory": ["panel"],
  "deskpet:use-general-chat": ["panel"],
  "deskpet:switch-project-context": ["panel"],
  "deskpet:switch-general-context": ["panel"],
  "deskpet:new-conversation": ["panel"],
  "deskpet:list-conversations": ["panel"],
  "deskpet:select-conversation": ["panel"],
  "deskpet:continue-conversation": ["panel"],
  "deskpet:rename-conversation": ["panel"],
  "deskpet:delete-conversation": ["panel"],
  "deskpet:send-prompt": ["panel"],
  "deskpet:cancel": ["panel"],
  "deskpet:remove-queued": ["panel"],
  "deskpet:end-session": ["panel"],
  "deskpet:dismiss-failed-start": ["panel"],
  "deskpet:close-panel": ["panel"],
  "deskpet:update-settings": ["panel"],
  "deskpet:change-shortcut": ["panel"],
  "deskpet:set-shortcut-recording": ["panel"],
  "deskpet:mark-seen": ["panel"],
  "deskpet:answer-permission": ["panel"],
  "deskpet:mark-read": ["panel"],
  "deskpet:mark-all-read": ["panel"],
  "deskpet:dismiss-first-run-help": ["panel"],
  "deskpet:open-install-guide": ["panel"],
  "deskpet:open-panel": ["pet"],
  "deskpet:pet-close-panel": ["pet"],
  "deskpet:set-quick-bubble": ["pet"],
  "deskpet:quick-send": ["pet"],
  "deskpet:quick-cancel": ["pet"],
  "deskpet:quick-mark-seen": ["pet"],
  "deskpet:open-unread": ["pet"],
  "deskpet:review-request": ["pet"],
  "deskpet:open-problem": ["pet"],
  "deskpet:move-pet": ["pet"],
  "deskpet:set-panel-docked": ["panel"],
  "deskpet:quit": ["panel"],
});

/**
 * Every one-way `ipcMain.on` channel of the production app and its window.
 * @type {Readonly<Record<string, readonly RendererPage[]>>}
 */
export const SEND_ROUTES = Object.freeze({
  "deskpet:set-passthrough": ["pet"],
  "deskpet:panel-draft": ["panel"],
  "deskpet:approval-presented": ["panel"],
});

/**
 * The production channels the harness sends to a renderer: the snapshot and each window's layout.
 * (Production has four more, which ask a page to show or focus something; the harness never sends them.)
 */
export const RENDERER_EVENTS = Object.freeze({
  snapshot: "deskpet:snapshot",
  petLayout: "deskpet:pet-layout",
  panelLayout: "deskpet:panel-layout",
});

/** Every test profile lives in the OS temp folder under a name with this prefix. */
export const USER_DATA_PREFIX = "deskpet-visual-";

/** @typedef {{ x: number; y: number; width: number; height: number }} Rect */
/**
 * What the visual tests ask the harness to open (`harness.open`).
 * @typedef {{
 *   surface: import("../../../src/desktop/renderer-trust.mjs").RendererPage;
 *   snapshot: Record<string, unknown>;
 *   theme: "light" | "dark";
 *   workArea: Rect;
 *   cat: { x: number; y: number };
 *   docked?: boolean;
 * }} OpenOptions
 */
