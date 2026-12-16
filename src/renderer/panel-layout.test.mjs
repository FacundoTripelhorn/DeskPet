import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readRendererStyles } from "../../tests/support/renderer-css.mjs";
import { loginLabel } from "./panel-settings.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const panel = readFileSync(path.join(here, "panel-main.tsx"), "utf8");
const settings = readFileSync(path.join(here, "PanelSettings.tsx"), "utf8");
const header = readFileSync(path.join(here, "PanelHeader.tsx"), "utf8");
const css = readRendererStyles();

test("compact composer leaves diagnostics outside the permanent reading layout", () => {
  assert.match(panel, /className="composer composer-compact"/);
  assert.match(panel, /className="composer-entry"/);
  assert.match(panel, /<textarea[\s\S]*?ref=\{composerRef\}[\s\S]*?rows=\{1\}/);
  assert.match(panel, /useLayoutEffect\([\s\S]*?resizeComposer\(composerRef\.current\)/);
  assert.match(panel, /ResizeObserver/);
  assert.doesNotMatch(panel, /<details className="session-details">/);
  assert.doesNotMatch(panel, /Permissions are rejected automatically/);
  assert.match(panel, /view === PanelView\.SETTINGS \? \(/);
  assert.match(panel, /<PanelHeader /);
  assert.match(header, /aria-label="Settings and diagnostics"/);
  assert.match(css, /\.composer-compact \.composer-entry textarea\s*\{[^}]*min-height:\s*56px;[^}]*max-height:\s*128px/s);
  assert.match(css, /\.panel-scroll\.panel-settings-scroll\s*\{\s*overflow-y:\s*auto;/);
  assert.match(css, /\.chat\s*\{[^}]*flex:\s*1 1 0;[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto;/s);
});

test("settings preserves real controls, CLI diagnostics and security warnings", () => {
  assert.match(settings, /<SettingsPreferences settings=\{snapshot\.settings\} onChange=\{\(patch\) => void api\?\.updateSettings\(patch\)\} \/>/);
  assert.match(settings, /\{snapshot\.cli\.detail\}/);
  assert.match(settings, /\{loginLabel\(snapshot\)\}/);
  assert.match(settings, /onCheck/);
  assert.match(settings, /snapshot\.permissions/);
  // Commands wait for Allow once or Deny in the panel; settings only describe that.
  assert.match(settings, /Other permissions are rejected automatically\. Nothing is approved automatically, and there is no "always allow"\./);
  assert.match(settings, /Some reads can still run without asking/);
  assert.doesNotMatch(settings, /<button[^>]*>\s*Allow|Approve all|answerPermission|nativeTheme\.themeSource/);
  // Two Cursor sessions can be live at once; Settings never says there is only one.
  assert.match(settings, /"Starts with your first message\."/);
  assert.doesNotMatch(settings, /One Cursor session at a time/);
});

test("settings diagnostics distinguish missing CLI and authentication without guessing", () => {
  const snap = { cli: { available: false }, auth: { checked: false, authenticated: false } };
  assert.match(loginLabel(snap), /Unavailable/);
  snap.cli.available = true;
  assert.match(loginLabel(snap), /first message/);
  snap.auth.checked = true;
  assert.match(loginLabel(snap), /agent login/);
  snap.auth.authenticated = true;
  assert.match(loginLabel(snap), /Logged in/);
});

test("changing conversations and project context shows truthful progress", () => {
  assert.match(panel, /navigationLabel \?\? \(viewingStatus\?\.text \?\? status\.text\)/);
  assert.match(panel, /viewingHeaderStatus\(snapshot/);
  assert.match(panel, /resume-waiting/);
  assert.match(panel, /continueConversation\(id\)/);
  assert.match(panel, /continueBusyId/, "Continue must not hold navigationBusy across session/load");
  assert.match(panel, /continueBusyAfterNavigation/, "abandoning a restore must release Continue busy");
  assert.match(panel, /abandoned\) continueAttempt\.current \+= 1/, "abandon must retire attempt ownership");
  assert.match(panel, /continueClickAllowed/);
  assert.match(panel, /continueInFlight/, "Continue busy must show a non-actionable waiting state");
  assert.match(panel, /shouldApplyContinueOutcome/, "stale Continue success must not close History");
  assert.match(panel, /continueAttempt/, "stale Continue finally must not clear a newer retry");
  assert.match(panel, /setContinueBusyId/);
  assert.match(panel, /navigate\("Choosing project…", \(\) => api\?\.switchProjectContext\(\)/);
  assert.match(panel, /navigate\("Switching to General…", \(\) => api\?\.switchGeneralContext\(\)/);
  assert.match(panel, /navigate\("Starting a new chat…", \(\) => api\?\.newConversation\(\)/);
  assert.match(panel, /"Loading conversation…"/);
  assert.match(panel, /role="status"/);
  assert.match(panel, /finally \{\s*navigationBusy\.current = false;\s*setNavigationLabel\(null\)/s);
});
test("the composer has real queued removal, a context change without confirmation, and Enter send", () => {
  assert.match(panel, /shouldSendOnKey\(event\)/);
  assert.match(panel, /sendLock\.current/);
  assert.match(panel, /aria-label="Choose conversation context"/);
  // A context change only focuses a draft in the other context: nothing ends, so nothing asks.
  assert.match(panel, /if \(kind === "project"\) void onPick\(\);\s*else void onGeneral\(\);/);
  assert.doesNotMatch(panel, /contextChangeNeedsConfirmation|contextConfirm|Confirm context change/);
  assert.match(panel, /api\?\.switchProjectContext\(\)/);
  assert.match(panel, /switchGeneralContext\(\)/);
  assert.match(panel, /onRemoveQueued=\{\(id\) => void onRemoveQueued\(id\)\}/);
  assert.match(panel, /api\?\.removeQueued\(\{ conversationId: snapshotRef\.current\?\.conversation\.id \?\? "", id \}\)/);
});

test("stacked composer visually separates the editor and fixed-size action toolbar", () => {
  assert.match(panel, /className="composer-entry"[\s\S]*?<textarea[\s\S]*?<\/div>\s*<div className="composer-context">/);
  assert.match(panel, /className="composer-toolbar"[\s\S]*?className="context-trigger-label"[\s\S]*?className="composer-actions"/);
  assert.match(panel, /className="composer-actions"[\s\S]*?composer-stop[\s\S]*?composer-send/);
  assert.match(panel, /<div className="composer-meta">[\s\S]*?Enter sends · Shift\+Enter adds a line[\s\S]*?New chat/);
  assert.match(panel, /"Write to Dinosaurio…"/);
  assert.match(css, /\.composer-entry\s*\{[^}]*display:\s*block;/s);
  assert.match(css, /\.composer-compact \.composer-entry textarea\s*\{[^}]*height:\s*56px;[^}]*min-height:\s*56px;[^}]*max-height:\s*128px;/s);
  assert.match(css, /\.composer-compact \.composer-context\s*\{[^}]*border-top:\s*0;[^}]*background:\s*var\(--dp-surface\);/s);
  assert.match(css, /\.composer-toolbar\s*\{[^}]*display:\s*flex;[^}]*justify-content:\s*space-between;[^}]*align-items:\s*center;/s);
  assert.match(css, /\.composer-actions \.composer-send,[\s\S]*?height:\s*32px;[^}]*min-height:\s*32px;/s);
  assert.match(css, /\.context-trigger-label\s*\{[^}]*text-overflow:\s*ellipsis;/s);
  assert.match(css, /\.composer-hint\s*\{[^}]*font-size:\s*var\(--dp-type-status-size\);[^}]*color:\s*var\(--dp-text-subtle\);/s);
});

test("busy project picker makes the restriction the main content, not a tiny footer", () => {
  assert.match(panel, /contextSwitchNotice\(Boolean\(navigationLabel\)\)/);
  assert.match(panel, /\{contextNotice \? \(/);
  assert.match(panel, /className="context-menu-blocked" role="status"/);
  assert.match(panel, /contextNotice\.title/);
  assert.match(panel, /contextNotice\.detail/);
  assert.doesNotMatch(panel, /Finish or cancel the current reply before changing context/);
  assert.match(css, /\.context-menu-blocked\s*\{[^}]*background:\s*var\(--dp-warn-bg\);[^}]*color:\s*var\(--dp-warn-text\);/s);
  assert.match(css, /\.context-menu-blocked-title\s*\{[^}]*font-size:\s*var\(--dp-type-body-size\);[^}]*font-weight:\s*700;/s);
});

test("the tray's Settings item opens the panel on Settings, through the same intent as History", () => {
  const tray = readFileSync(path.join(here, "..", "main", "tray.ts"), "utf8");
  const main = readFileSync(path.join(here, "..", "main", "index.ts"), "utf8");
  assert.match(tray, /\{ label: "Settings…", click: \(\) => actions\.openSettings\(\) \}/);
  assert.match(main, /openSettings: \(\) => void openPanelView\(PanelView\.SETTINGS, "tray-settings"\)/);
  assert.match(main, /openHistory: \(\) => void openPanelView\(PanelView\.HISTORY, "history-shortcut"\)/);
  assert.match(main, /webContents\.send\(IpcChannel\.OPEN_VIEW, view\)/);
});

test("only the main process's theme module sets Electron's theme source", () => {
  const themeModule = readFileSync(path.join(here, "..", "main", "theme.ts"), "utf8");
  assert.match(themeModule, /nativeTheme\.themeSource = source/);
  assert.match(themeModule, /THEME_SOURCE/);
});

test("the shortcut recorder sends a key press, never a chord, and keeps it from the panel's own keys", () => {
  const recorder = readFileSync(path.join(here, "ShortcutSettings.tsx"), "utf8");
  const words = readFileSync(path.join(here, "shortcut-settings.mjs"), "utf8");
  assert.match(recorder, /event\.preventDefault\(\);\s*event\.stopPropagation\(\);/);
  assert.match(recorder, /press: \{ code, ctrlKey, altKey, shiftKey, metaKey \}/);
  assert.doesNotMatch(recorder, /accelerator:/, "the page never names a chord to register");
  for (const file of [recorder, words]) {
    assert.doesNotMatch(file, /shortcut-registry|desktop\/shortcut\.mjs|process\./, "only pure helpers cross into the page");
  }
});
