import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { LiveStatus } from "../app/live-status.mjs";
import { MAX_LIVE_SESSIONS, SHIPPED_MAX_LIVE_SESSIONS } from "../app/session-limits.mjs";
import { activeNow, armEndSession, headerEndSession, historyRows, NO_OTHER_CONVERSATIONS } from "./active-now.mjs";
import { composerState } from "./composer.mjs";
import { historyEmptyText } from "./history.mjs";
import { MenuKey, movesInMenu, nextMenuIndex, opensMenu } from "./menu-keys.mjs";

/* The panel header's End session…, the composer's New chat during a reply, and History's list
   beside Active now, with one session allowed and with several. */

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const SAVED = "00000000-0000-4000-8000-00000000000c";
const SESSION_A = "00000000-0000-4000-8000-0000000000aa";

/**
 * @param {string} id
 * @param {Record<string, unknown>} [overrides]
 */
const row = (id, overrides = {}) => ({
  conversationId: id,
  title: id === A ? "Refactor tests" : "Migrate handlers",
  context: { kind: "project", label: id === A ? "deskpet" : "api-service" },
  status: LiveStatus.WORKING,
  focused: false,
  unread: 0,
  queued: 0,
  since: 1,
  ...overrides,
});

/**
 * @param {string} id
 * @param {Record<string, unknown>} [overrides]
 */
const item = (id, overrides = {}) => ({
  id, title: id, context: { kind: "general", label: "General chat" }, updatedAt: 1, status: "ended", messageCount: 2, current: false, live: false, ...overrides,
});

/**
 * A is on screen and working, B works in the background: what main publishes with limit 2.
 * @param {Record<string, unknown>} [overrides]
 */
function snapshot(overrides = {}) {
  return {
    capacity: { used: 2, limit: SHIPPED_MAX_LIVE_SESSIONS },
    live: [row(A, { focused: true }), row(B)],
    conversation: { id: A, title: "Refactor tests" },
    context: { kind: "project", label: "deskpet" },
    viewing: null,
    phase: "working",
    setup: null,
    sessions: [{ deskpetSessionId: SESSION_A, active: true }],
    activeSessionId: SESSION_A,
    messages: [{ id: "m" }],
    queued: 0,
    history: { loaded: true, items: [item(A, { current: true, live: true }), item(B, { live: true }), item(SAVED)] },
    ...overrides,
  };
}

/** @param {string} status */
const withStatus = (status) => snapshot({ live: [row(A, { focused: true, status }), row(B)] });

test("the header offers End session only while the shown conversation holds a session Active now could end", () => {
  for (const status of [LiveStatus.WORKING, LiveStatus.NEEDS_YOU, LiveStatus.COMPLETED, LiveStatus.READY, LiveStatus.FAILED]) {
    assert.equal(headerEndSession(withStatus(status)), A, status);
  }
  for (const status of [LiveStatus.STARTING, LiveStatus.RESTORING, LiveStatus.START_FAILED, LiveStatus.DISCONNECTED, LiveStatus.ENDING, "unknown"]) {
    assert.equal(headerEndSession(withStatus(status)), null, status);
  }
  // A saved conversation on screen, a draft with no live row, or no runtime instance to bind: no menu.
  assert.equal(headerEndSession(snapshot({ viewing: { id: SAVED } })), null);
  assert.equal(headerEndSession(snapshot({ conversation: { id: SAVED, title: null }, live: [row(A), row(B)] })), null);
  assert.equal(headerEndSession(snapshot({ activeSessionId: null })), null);
  // Only the focused row counts, never a background one with the same id as a stale view.
  assert.equal(headerEndSession(snapshot({ live: [row(A, { focused: false }), row(B, { focused: true })] })), null);
  assert.equal(headerEndSession(null), null);
  assert.equal(headerEndSession({}), null);
});

test("with one session allowed the header has no End session, whatever the status", () => {
  for (const status of [LiveStatus.WORKING, LiveStatus.READY]) {
    const single = { ...withStatus(status), capacity: { used: 1, limit: MAX_LIVE_SESSIONS }, live: [row(A, { focused: true, status })] };
    assert.equal(headerEndSession(single), null, status);
  }
  // A snapshot without a limit is the compatibility mode too.
  assert.equal(headerEndSession({ ...snapshot(), capacity: undefined }), null);
});

test("the header opens the same confirmation as History's Active now row, bound to the runtime and the running state", () => {
  for (const [phase, stopRunning] of [["working", true], ["completed", false]]) {
    const shown = snapshot({ phase });
    const fromHeader = armEndSession(headerEndSession(shown), shown);
    const historyRow = activeNow(shown).rows.find((candidate) => candidate.shown && candidate.canEnd);
    assert.deepEqual(fromHeader, armEndSession(historyRow?.conversationId ?? null, shown));
    assert.deepEqual(fromHeader, { conversationId: A, sessionId: SESSION_A, stopRunning });
  }
  // Still starting: ending stops the setup, so the confirmation says so.
  const starting = snapshot({ phase: "idle", setup: "starting" });
  assert.equal(armEndSession(headerEndSession(starting), starting)?.stopRunning, true);
});

test("New chat in the composer works during a reply with several sessions, and keeps its single-session rules", () => {
  /** @param {Record<string, unknown>} overrides */
  const several = (overrides) => composerState(snapshot(overrides), "");
  /** @param {Record<string, unknown>} overrides */
  const single = (overrides) => composerState(snapshot({ capacity: { used: 1, limit: MAX_LIVE_SESSIONS }, ...overrides }), "");
  // Several sessions: New chat only moves focus to a draft, so a reply, a queue or a setup does not block it.
  assert.equal(several({ phase: "working" }).canStartNew, true);
  assert.equal(several({ phase: "stalled", queued: 2 }).canStartNew, true);
  assert.equal(several({ phase: "idle", setup: "connecting", sessions: [] }).canStartNew, true);
  assert.equal(several({ phase: "completed" }).canStartNew, true);
  // Limit 1: disabled while anything runs, as before.
  assert.equal(single({ phase: "working" }).canStartNew, false);
  assert.equal(single({ phase: "completed", queued: 1 }).canStartNew, false);
  assert.equal(single({ phase: "idle", setup: "starting", sessions: [] }).canStartNew, false);
  assert.equal(single({ phase: "completed" }).canStartNew, true);
  assert.equal(composerState({ ...snapshot({ phase: "working" }), capacity: undefined }, "").canStartNew, false);
  // Nothing started yet: there is no New chat to offer, with either limit.
  assert.equal(several({ phase: "idle", sessions: [] }).canStartNew, false);
  assert.equal(single({ phase: "idle", sessions: [] }).canStartNew, false);
});

test("History does not repeat a conversation that Active now lists", () => {
  const view = historyRows(snapshot());
  assert.deepEqual(view.items.map((entry) => entry.id), [SAVED]);
  assert.equal(view.emptyText, historyEmptyText({ loaded: true, items: [] }));
  // Every saved conversation is live: the list says there is nothing else.
  const onlyLive = snapshot({ history: { loaded: true, items: [item(A, { current: true, live: true }), item(B, { live: true })] } });
  assert.deepEqual(historyRows(onlyLive), { items: [], emptyText: NO_OTHER_CONVERSATIONS });
  // A failed start in Active now is listed there, so its saved row is not repeated either.
  const failed = snapshot({ live: [row(A, { focused: true }), row(B, { status: LiveStatus.START_FAILED })] });
  assert.deepEqual(historyRows(failed).items.map((entry) => entry.id), [SAVED]);
});

test("with Active now hidden, History is unchanged and the live conversation keeps its row", () => {
  // Only the shown conversation is live: no group, so its ordinary row (and its Rename) stays.
  const alone = snapshot({ live: [row(A, { focused: true })], capacity: { used: 1, limit: SHIPPED_MAX_LIVE_SESSIONS } });
  assert.equal(activeNow(alone).visible, false);
  assert.deepEqual(historyRows(alone).items, alone.history.items);
  // Limit 1 never shows the group.
  const single = snapshot({ capacity: { used: 1, limit: MAX_LIVE_SESSIONS } });
  assert.deepEqual(historyRows(single).items, single.history.items);
  // Not loaded yet: the loading line, as before.
  const loading = snapshot({ history: { loaded: false, items: [] } });
  assert.equal(historyRows(loading).emptyText, historyEmptyText(loading.history));
});

test("the header menu's keys follow the menu button pattern", () => {
  assert.equal(opensMenu(MenuKey.DOWN), true);
  assert.equal(opensMenu(MenuKey.UP), true);
  assert.equal(opensMenu(MenuKey.ESCAPE), false);
  assert.equal(movesInMenu(MenuKey.HOME), true);
  assert.equal(movesInMenu(MenuKey.TAB), false);
  assert.equal(nextMenuIndex(-1, 1, MenuKey.DOWN), 0);
  assert.equal(nextMenuIndex(0, 1, MenuKey.DOWN), 0, "one item: focus stays on it");
  assert.equal(nextMenuIndex(0, 3, MenuKey.UP), 2, "wraps to the last");
  assert.equal(nextMenuIndex(2, 3, MenuKey.DOWN), 0, "wraps to the first");
  assert.equal(nextMenuIndex(1, 3, MenuKey.HOME), 0);
  assert.equal(nextMenuIndex(1, 3, MenuKey.END), 2);
  assert.equal(nextMenuIndex(0, 0, MenuKey.DOWN), -1);
});

test("End session in the header is a menu, never next to Stop, and reuses the panel's one confirmation", () => {
  /** @param {string} name */
  const read = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
  const panel = read("./panel-main.tsx");
  const header = read("./PanelHeader.tsx");
  const menu = read("./SessionMenu.tsx");
  // A menu button with a menu, its item, Esc back to the button.
  assert.match(menu, /aria-haspopup="menu"/);
  assert.match(menu, /aria-expanded=\{menu\.open\}/);
  assert.match(menu, /role="menu"/);
  assert.match(menu, /role="menuitem"/);
  assert.match(menu, /event\.key === MenuKey\.ESCAPE\)[\s\S]*?triggerRef\.current\?\.focus\(\)/);
  // A press outside closes it: the listener is added and removed for the same named event.
  assert.match(menu, /const OUTSIDE_POINTER_EVENT = "pointerdown" satisfies keyof DocumentEventMap;/);
  assert.match(menu, /addEventListener\(OUTSIDE_POINTER_EVENT, closeOutside\)[\s\S]*?removeEventListener\(OUTSIDE_POINTER_EVENT, closeOutside\)/);
  // The item sends nothing itself: it asks the panel, which opens the same confirmation as History.
  assert.doesNotMatch(menu + header, /api|endSession\(|cancel\(/);
  assert.match(panel, /endTarget=\{headerEndSession\(snapshot\)\} onEndSession=\{onHeaderEndSession\}/);
  assert.match(panel, /function onHeaderEndSession\(conversationId: string\) \{[\s\S]*?endSession\.ask\(conversationId\);/);
  assert.match(panel, /onRequestEndSession\(row: LiveConversation\)[\s\S]*?endSession\.ask\(row\.conversationId\);/);
  // Stop is the composer's, End session the header's.
  assert.doesNotMatch(header + menu, /onCancel|composer-stop|>\s*Stop\s*<|Cancel current reply/);
  const actions = panel.slice(panel.indexOf('<div className="composer-actions">'), panel.indexOf('<div className="composer-meta">'));
  assert.match(actions, /composer-stop/);
  assert.doesNotMatch(actions, /End session|SessionMenu|onHeaderEndSession/);
  // New chat no longer asks with several sessions, and its state is composerState's.
  assert.match(panel, /onClick=\{\(\) => \(multi \? void onNewConversation\(\) : setConfirmNew\(true\)\)\} disabled=\{!canStartNew\}/);
});
