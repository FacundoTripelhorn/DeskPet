import assert from "node:assert/strict";
import test from "node:test";
import { PanelPhase } from "../app/pet-state.mjs";
import { DesktopBubbleKind, desktopBubble, desktopBubbleMayShow, problemKey, rememberBubbles } from "./desktop-bubble.mjs";

const CONVERSATION = "c0de0000-0000-4000-8000-000000000001";
const COMMAND = "npm test";
const REPLY = "The cache keeps tide tables for ten minutes.";
const fresh = { quickOpen: false, problemSeen: null, helloSeen: false };
const SAVED_CONVERSATION = { id: "c0de0000-0000-4000-8000-000000000002" };

/** A quiet desktop: panel and Quick Bubble closed, previews on, an ordinary conversation. */
function snapshot(overrides = {}) {
  return {
    phase: PanelPhase.IDLE,
    panelOpen: false,
    setup: null,
    sessions: [{ deskpetSessionId: "s1" }],
    messages: [{ id: "m1" }, { id: "m2" }],
    conversation: { id: CONVERSATION },
    history: { loaded: true, items: [{ id: CONVERSATION }] },
    firstRun: { helpDismissed: true },
    settings: { desktopPreviews: true },
    needsYou: { count: 0, desktop: false },
    approvals: [],
    speechPreview: null,
    ...overrides,
  };
}

const firstLaunch = (overrides = {}) => snapshot({
  sessions: [], messages: [], history: { loaded: true, items: [] }, firstRun: { helpDismissed: false }, ...overrides,
});

test("nothing to say: no bubble", () => {
  assert.equal(desktopBubble(snapshot(), fresh), null);
  assert.equal(desktopBubble(null, fresh), null);
});

test("one bubble at a time: Needs you, then a problem, then hello, then a finished reply", () => {
  const everything = firstLaunch({
    phase: PanelPhase.DISCONNECTED,
    needsYou: { count: 1, desktop: true },
    approvals: [{ command: COMMAND }],
    speechPreview: { text: REPLY },
  });
  assert.deepEqual(desktopBubble(everything, fresh), { kind: DesktopBubbleKind.NEEDS_YOU, command: COMMAND });
  const noRequest = { ...everything, needsYou: { count: 0, desktop: false } };
  assert.equal(desktopBubble(noRequest, fresh)?.kind, DesktopBubbleKind.PROBLEM);
  const noProblem = { ...noRequest, phase: PanelPhase.IDLE };
  assert.equal(desktopBubble(noProblem, fresh)?.kind, DesktopBubbleKind.HELLO);
  assert.deepEqual(desktopBubble(noProblem, { ...fresh, helloSeen: true }), { kind: DesktopBubbleKind.REPLY, text: REPLY });
});

test("a request in another conversation is named without its command", () => {
  const elsewhere = snapshot({ needsYou: { count: 1, desktop: true }, approvals: [] });
  assert.deepEqual(desktopBubble(elsewhere, fresh), { kind: DesktopBubbleKind.NEEDS_YOU, command: null });
  assert.equal(desktopBubble(elsewhere, { ...fresh, quickOpen: true }), null, "the Quick Bubble shows it itself");
});

test("a disconnected or failed turn shows its problem until the panel or the Quick Bubble shows it", () => {
  for (const phase of [PanelPhase.DISCONNECTED, PanelPhase.ERROR]) {
    const failed = snapshot({ phase });
    const bubble = desktopBubble(failed, fresh);
    assert.equal(bubble?.kind, DesktopBubbleKind.PROBLEM, phase);
    assert.ok(bubble.title && bubble.body, "fixed wording, never Cursor's error text");
    assert.equal(desktopBubble({ ...failed, panelOpen: true }, fresh), null, "the panel shows it instead");
    assert.equal(desktopBubble(failed, { ...fresh, quickOpen: true }), null, "the Quick Bubble shows it instead");
    assert.equal(desktopBubble({ ...failed, settings: { desktopPreviews: false } }, fresh), null, "previews off: no bubble");

    const seenInPanel = rememberBubbles({ ...failed, panelOpen: true }, fresh);
    assert.equal(seenInPanel.problemSeen, problemKey(failed));
    assert.equal(desktopBubble(failed, seenInPanel), null, "closing the panel does not bring it back");
    const seenInBubble = rememberBubbles(failed, { ...fresh, quickOpen: true });
    assert.equal(desktopBubble(failed, { ...seenInBubble, quickOpen: false }), null);

    // A full message window keeps its length: the new turn's ids still make a new problem.
    const later = snapshot({ phase, messages: [{ id: "m3" }, { id: "m4" }] });
    assert.notEqual(problemKey(later), problemKey(failed), "a new problem gets a new key");
    assert.equal(desktopBubble(later, seenInPanel)?.kind, DesktopBubbleKind.PROBLEM);
  }
  for (const phase of [PanelPhase.IDLE, PanelPhase.WORKING, PanelPhase.COMPLETED, PanelPhase.CANCELLED, PanelPhase.STALLED]) {
    assert.equal(problemKey(snapshot({ phase })), null, phase);
  }
});

test("a problem stays while the panel shows another, saved conversation", () => {
  const failed = snapshot({ phase: PanelPhase.DISCONNECTED });
  const elsewhere = rememberBubbles({ ...failed, panelOpen: true, viewing: SAVED_CONVERSATION }, fresh);
  assert.equal(elsewhere.problemSeen, null, "that panel never showed this conversation");
  assert.equal(elsewhere.helloSeen, true, "opening the panel still puts hello away");
  assert.equal(desktopBubble(failed, elsewhere)?.kind, DesktopBubbleKind.PROBLEM, "back on the desktop it shows");
});

test("main asks for the bubble's placement whenever any desktop bubble may show", () => {
  assert.equal(desktopBubbleMayShow(snapshot()), false, "nothing to say");
  assert.equal(desktopBubbleMayShow(snapshot({ phase: PanelPhase.ERROR })), true, "a problem");
  assert.equal(desktopBubbleMayShow(firstLaunch()), true, "hello");
  assert.equal(desktopBubbleMayShow(snapshot({ speechPreview: { text: REPLY } })), true, "a reply");
  assert.equal(desktopBubbleMayShow(snapshot({ needsYou: { count: 1, desktop: true } })), true, "needs you");
  assert.equal(desktopBubbleMayShow(snapshot({ phase: PanelPhase.ERROR, quickBubbleOpen: true })), false,
    "the Quick Bubble has the room instead");
  assert.equal(desktopBubbleMayShow(null), false);
});

test("hello shows on first launch only, while nothing has been said, and goes once he is opened", () => {
  assert.equal(desktopBubble(firstLaunch(), fresh)?.kind, DesktopBubbleKind.HELLO);
  for (const [why, overrides] of [
    ["help dismissed", { firstRun: { helpDismissed: true } }],
    ["a saved conversation", { history: { loaded: true, items: [{ id: CONVERSATION }] } }],
    ["a message", { messages: [{ id: "m1" }] }],
    ["a session", { sessions: [{ deskpetSessionId: "s1" }] }],
    ["starting", { setup: "connecting" }],
    ["panel open", { panelOpen: true }],
    ["previews off", { settings: { desktopPreviews: false } }],
  ]) {
    assert.equal(desktopBubble(firstLaunch(overrides), fresh), null, why);
  }
  assert.equal(rememberBubbles(firstLaunch({ panelOpen: true }), fresh).helloSeen, true);
  assert.equal(rememberBubbles(firstLaunch(), { ...fresh, quickOpen: true }).helloSeen, true);
  assert.equal(rememberBubbles(firstLaunch(), fresh).helloSeen, false, "a snapshot alone does not use it up");
  assert.equal(desktopBubble(firstLaunch(), { ...fresh, helloSeen: true }), null);
});

test("a finished reply's preview shows as main sent it", () => {
  assert.deepEqual(desktopBubble(snapshot({ speechPreview: { text: REPLY } }), fresh), { kind: DesktopBubbleKind.REPLY, text: REPLY });
  assert.equal(desktopBubble(snapshot({ speechPreview: { text: "" } }), fresh), null);
});
