import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DeskPetController } from "../app/controller.mjs";
import { chunk, countMethod, createFakeAgent, INIT_RESULT, lastMessage, waitFor } from "../app/fake-cursor-agent.mjs";
import { dispatchIpc } from "../app/ipc.mjs";
import { displayMatching, displayNearestPoint } from "./geometry.mjs";
import { PetPresence } from "./presence.mjs";
import { HELD_PRESS_MS, createComposerFocusRequest, createQuickBubbleShortcut, quickShortcutAction } from "./quick-bubble-shortcut.mjs";

const PRIMARY = {
  id: 1,
  scaleFactor: 1,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 0, width: 1920, height: 1032 },
};

function fakeScreen() {
  const screen = new EventEmitter();
  screen.getAllDisplays = () => [PRIMARY];
  screen.getPrimaryDisplay = () => PRIMARY;
  screen.getDisplayMatching = (rect) => displayMatching(rect, [PRIMARY]);
  screen.getDisplayNearestPoint = (point) => displayNearestPoint(point, [PRIMARY]);
  screen.getCursorScreenPoint = () => ({ x: 960, y: 540 });
  return screen;
}

function fakeWindow(calls) {
  const win = new EventEmitter();
  Object.assign(win, {
    bounds: { x: 0, y: 0, width: 10, height: 10 },
    visible: true,
    minimized: false,
    topmost: true,
    focused: false,
    isDestroyed: () => false,
    getBounds: () => ({ ...win.bounds }),
    setBounds(next) { calls.push("pet:setBounds"); win.bounds = { ...next }; },
    isMinimized: () => win.minimized,
    restore() { win.minimized = false; },
    isVisible: () => win.visible,
    isFocused: () => win.focused,
    show() { calls.push("pet:show"); win.visible = true; win.focused = true; },
    showInactive() { calls.push("pet:showInactive"); win.visible = true; },
    hide() { calls.push("pet:hide"); win.visible = false; win.focused = false; },
    moveTop() { calls.push("pet:moveTop"); },
    setAlwaysOnTop(flag) { win.topmost = flag; },
    isAlwaysOnTop: () => win.topmost,
  });
  return win;
}

/**
 * The same wiring as src/main/index.ts, with the Electron effects recorded in `calls`:
 * a real controller, a real PetPresence, and the panel's draft flag.
 */
function harness({ agent = createFakeAgent(), hidden = false, clock } = {}) {
  const calls = [];
  const controller = new DeskPetController({
    timeoutMs: 1500,
    resolveLaunch: () => ({ command: "agent", args: ["acp"], note: "direct-binary" }),
    spawnImpl: () => agent.spawn(),
    generalChatDirectory: join(mkdtempSync(join(tmpdir(), "deskpet-shortcut-userdata-")), "general-chat"),
  });
  const win = fakeWindow(calls);
  const env = { win, panelVisible: false, panelDraft: false, quitting: false, summonFails: false };
  const presence = new PetPresence({
    screen: fakeScreen(),
    topmostLevel: "pop-up-menu",
    getWindow: () => win,
    onHiddenChange: (isHidden) => controller.setPetHidden(isHidden),
  });
  win.bounds = presence.restore(hidden ? { cat: { x: 1500, y: 900 }, displayId: 1, relative: { x: 0.8, y: 0.9 }, hidden: true } : null);
  if (hidden) {
    win.visible = false;
    controller.setPetHidden(true);
  }
  // main's broadcast(): every snapshot sets the bubbles on the pet window's layout.
  controller.subscribe((snapshot) => presence.setBubbles({
    preview: Boolean(snapshot.speechPreview?.text),
    quick: snapshot.quickBubbleOpen === true,
  }));
  const shortcut = createQuickBubbleShortcut({
    state: () => {
      const snapshot = controller.snapshot();
      return {
        quickOpen: snapshot.quickBubbleOpen === true,
        panelOpen: snapshot.panelOpen === true,
        panelDraft: env.panelDraft,
        petShown: presence.shownAndReachable(),
      };
    },
    summon: async () => {
      calls.push("summon");
      if (env.summonFails) return { ok: false };
      return presence.summon({ source: "quick-bubble-shortcut", activate: false });
    },
    setPanelOpen: (open) => {
      calls.push(`panel:${open ? "open" : "close"}`);
      controller.setPanelOpen(open);
    },
    hidePanelWindow: () => {
      calls.push("panel:hideWindow");
      env.panelVisible = false;
    },
    setQuickOpen: (open) => controller.setQuickBubbleOpen(open).quickBubbleOpen === open,
    focusComposer: () => {
      calls.push("focusComposer");
      win.focused = true;
    },
    releaseFocus: () => {
      calls.push("releaseFocus");
      win.focused = false;
    },
    keepPanelDraft: () => calls.push("keepPanelDraft"),
    isQuitting: () => env.quitting,
    // Without a test clock, every press is a separate, deliberate press.
    now: clock ? () => clock.now : (() => { let at = 0; return () => (at += 10_000); })(),
  });
  const openPanel = () => {
    controller.setPanelOpen(true);
    env.panelVisible = true;
  };
  return { agent, controller, presence, shortcut, calls, env, win, openPanel };
}

const count = (calls, name) => calls.filter((call) => call === name).length;

async function handshake(agent) {
  await waitFor(() => countMethod(agent, "initialize") > 0);
  agent.reply(lastMessage(agent, "initialize").id, INIT_RESULT);
  await waitFor(() => countMethod(agent, "authenticate") > 0);
  agent.reply(lastMessage(agent, "authenticate").id, {});
}

/** A running Cursor turn plus one queued follow-up, started from the panel. */
async function busyConversation(controller, agent) {
  controller.setProjectDirectory(mkdtempSync(join(tmpdir(), "deskpet-shortcut-project-")));
  const created = controller.createSession();
  await handshake(agent);
  await waitFor(() => countMethod(agent, "session/new") > 0);
  agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-1" });
  await created;
  const first = controller.sendPrompt("Long task");
  await waitFor(() => countMethod(agent, "session/prompt") === 1);
  chunk(agent, "sess-1", "Working on ");
  await waitFor(() => controller.snapshot().phase === "working");
  const second = controller.sendPrompt("And then this");
  await waitFor(() => controller.snapshot().queued === 1);
  // Shutdown ends both turns; the tests that care await them.
  first.catch(() => {});
  second.catch(() => {});
  return { first, second };
}

test("what one press does, from plain state", () => {
  const base = { quickOpen: false, panelOpen: false, panelDraft: false, petShown: true };
  assert.equal(quickShortcutAction(base), "open");
  assert.equal(quickShortcutAction({ ...base, quickOpen: true }), "close");
  // A bubble left open on a minimized or off-screen pet is brought back, not closed unseen.
  assert.equal(quickShortcutAction({ ...base, quickOpen: true, petShown: false }), "open");
  assert.equal(quickShortcutAction({ ...base, petShown: false }), "open");
  assert.equal(quickShortcutAction({ ...base, panelOpen: true }), "panel-to-bubble");
  assert.equal(quickShortcutAction({ ...base, panelOpen: true, panelDraft: true }), "keep-panel-draft");
  // A stale draft flag means nothing while the panel is closed.
  assert.equal(quickShortcutAction({ ...base, panelDraft: true }), "open");
});

test("a press opens the bubble on a visible cat and asks for focus once, starting nothing", async () => {
  const h = harness();
  try {
    assert.equal(await h.shortcut.press(), "opened");
    const snapshot = h.controller.snapshot();
    assert.equal(snapshot.quickBubbleOpen, true);
    assert.equal(h.presence.isHidden(), false);
    assert.equal(count(h.calls, "focusComposer"), 1);
    // Summon raised him without activating; focus came only from the explicit request.
    assert.equal(count(h.calls, "pet:show"), 0);
    assert.ok(h.calls.includes("pet:moveTop"), "a covered cat is brought forward");
    assert.ok(h.calls.indexOf("summon") < h.calls.indexOf("focusComposer"));
    // UI only: no process, no session, no message.
    assert.equal(h.agent.spawnCount, 0);
    assert.equal(snapshot.sessions.length, 0);
    assert.equal(snapshot.messages.length, 0);
  } finally {
    await h.controller.shutdown();
  }
});

test("a hidden Dinosaurio is summoned, not toggled, and the bubble opens focused", async () => {
  const h = harness({ hidden: true });
  try {
    assert.equal(h.presence.isHidden(), true);
    assert.equal(h.controller.setQuickBubbleOpen(true).quickBubbleOpen, false, "a hidden pet cannot hold a bubble");
    assert.equal(await h.shortcut.press(), "opened");
    assert.equal(h.presence.isHidden(), false);
    assert.equal(h.win.visible, true);
    assert.ok(h.calls.includes("pet:showInactive"), "shown without activation; focus is requested separately");
    assert.equal(h.controller.snapshot().quickBubbleOpen, true);
    assert.equal(count(h.calls, "focusComposer"), 1);
  } finally {
    await h.controller.shutdown();
  }
});

test("a second press closes the bubble but never hides Dinosaurio", async () => {
  const h = harness();
  try {
    await h.shortcut.press();
    assert.equal(await h.shortcut.press(), "closed");
    assert.equal(h.controller.snapshot().quickBubbleOpen, false);
    assert.equal(h.presence.isHidden(), false);
    assert.equal(h.win.visible, true);
    assert.equal(count(h.calls, "pet:hide"), 0);
    assert.equal(count(h.calls, "releaseFocus"), 1);
    assert.equal(count(h.calls, "summon"), 1, "closing does not summon");
    assert.equal(h.win.focused, false, "focus is released, the same way Esc releases it");
  } finally {
    await h.controller.shutdown();
  }
});

test("Esc and the shortcut share one state: either closes, and the next press reopens", async () => {
  const h = harness();
  try {
    await h.shortcut.press();
    // Esc, an outside click and blur all send this from the pet window.
    const hidden = await dispatchIpc(h.controller, "set-quick-bubble", { open: false });
    assert.equal(hidden.quickBubbleOpen, false);
    assert.equal(await h.shortcut.press(), "opened");
    assert.equal(count(h.calls, "focusComposer"), 2);
    assert.equal(h.controller.snapshot().quickBubbleOpen, true);
  } finally {
    await h.controller.shutdown();
  }
});

test("opening and closing by shortcut never cancels a running turn or drops queued messages", async () => {
  const agent = createFakeAgent();
  const h = harness({ agent });
  try {
    const { first, second } = await busyConversation(h.controller, agent);
    const before = h.controller.snapshot();
    assert.equal(before.phase, "working");
    assert.equal(before.queued, 1);

    for (let index = 0; index < 4; index += 1) await h.shortcut.press();
    const after = h.controller.snapshot();
    assert.equal(after.quickBubbleOpen, false);
    assert.equal(after.phase, "working");
    assert.equal(after.queued, 1);
    assert.equal(countMethod(agent, "session/cancel"), 0);
    assert.equal(agent.child.killed, false);
    assert.equal(after.sessions.length, 1);
    assert.equal(agent.spawnCount, 1);
    assert.deepEqual(after.messages.map((m) => m.content), before.messages.map((m) => m.content));

    // The turn and the queued follow-up still run in order.
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    await first;
    await waitFor(() => countMethod(agent, "session/prompt") === 2);
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    await second;
  } finally {
    await h.controller.shutdown();
  }
});

test("with the panel open and no unsent text, the shortcut switches to the bubble on the same conversation", async () => {
  const agent = createFakeAgent();
  const h = harness({ agent });
  try {
    await busyConversation(h.controller, agent);
    h.openPanel();
    const conversation = h.controller.snapshot().conversation.id;
    assert.equal(await h.shortcut.press(), "switched");
    const snapshot = h.controller.snapshot();
    assert.equal(snapshot.panelOpen, false);
    assert.equal(snapshot.quickBubbleOpen, true);
    assert.equal(snapshot.conversation.id, conversation);
    assert.equal(snapshot.phase, "working");
    assert.equal(snapshot.queued, 1);
    assert.equal(snapshot.sessions.length, 1);
    assert.equal(h.env.panelVisible, false);
    // The pet takes focus before the focused panel disappears.
    assert.ok(h.calls.indexOf("focusComposer") < h.calls.indexOf("panel:hideWindow"));
    assert.equal(countMethod(agent, "session/cancel"), 0);
  } finally {
    await h.controller.shutdown();
  }
});

test("with unsent panel text, the shortcut keeps the panel instead of hiding the draft", async () => {
  const h = harness();
  try {
    h.openPanel();
    h.env.panelDraft = true;
    assert.equal(await h.shortcut.press(), "kept-panel-draft");
    assert.equal(await h.shortcut.press(), "kept-panel-draft", "repeated presses keep pointing at the draft");
    const snapshot = h.controller.snapshot();
    assert.equal(snapshot.panelOpen, true);
    assert.equal(snapshot.quickBubbleOpen, false);
    assert.equal(h.env.panelVisible, true);
    assert.equal(count(h.calls, "keepPanelDraft"), 2);
    assert.equal(count(h.calls, "focusComposer"), 0, "the pet window never takes focus over the panel draft");
    assert.equal(count(h.calls, "panel:hideWindow"), 0);
    // Once the draft is sent or cleared, the next press switches.
    h.env.panelDraft = false;
    assert.equal(await h.shortcut.press(), "switched");
  } finally {
    await h.controller.shutdown();
  }
});

test("rapid presses run one at a time: one waits, extras are dropped, state stays consistent", async () => {
  const clock = { now: 1_000 };
  const h = harness({ clock });
  try {
    const first = h.shortcut.press();
    clock.now += HELD_PRESS_MS + 1;
    const second = h.shortcut.press();
    clock.now += HELD_PRESS_MS + 1;
    const third = h.shortcut.press();
    assert.deepEqual(await Promise.all([first, second, third]), ["opened", "closed", "dropped"]);
    assert.equal(h.controller.snapshot().quickBubbleOpen, false);
    assert.equal(count(h.calls, "summon"), 1);
    assert.equal(count(h.calls, "focusComposer"), 1);
    assert.equal(count(h.calls, "releaseFocus"), 1);
    assert.equal(h.presence.isHidden(), false);
  } finally {
    await h.controller.shutdown();
  }
});

test("a held chord (key auto-repeat) counts as one press", async () => {
  const clock = { now: 1_000 };
  const h = harness({ clock });
  try {
    const results = [];
    for (let index = 0; index < 6; index += 1) {
      results.push(await h.shortcut.press());
      clock.now += 35;
    }
    assert.deepEqual(results, ["opened", "held", "held", "held", "held", "held"]);
    assert.equal(h.controller.snapshot().quickBubbleOpen, true);
    clock.now += HELD_PRESS_MS + 1;
    assert.equal(await h.shortcut.press(), "closed", "a fresh press after release toggles again");
  } finally {
    await h.controller.shutdown();
  }
});

test("the tray's Quick Chat only opens: on an open bubble it raises and refocuses", async () => {
  const h = harness();
  try {
    assert.equal(await h.shortcut.press({ mode: "open" }), "opened");
    assert.equal(await h.shortcut.press({ mode: "open" }), "opened");
    assert.equal(h.controller.snapshot().quickBubbleOpen, true);
    assert.equal(count(h.calls, "focusComposer"), 2);
    assert.equal(count(h.calls, "releaseFocus"), 0);
  } finally {
    await h.controller.shutdown();
  }
});

test("no focus is requested when the bubble did not really open", async () => {
  const h = harness();
  try {
    h.env.summonFails = true;
    assert.equal(await h.shortcut.press({ mode: "open" }), "unavailable");
    assert.equal(h.controller.snapshot().quickBubbleOpen, false);
    h.env.summonFails = false;
    await h.controller.shutdown();
    // The controller refuses to open once it is shutting down.
    assert.equal(await h.shortcut.press({ mode: "open" }), "refused");
    assert.equal(count(h.calls, "focusComposer"), 0);
  } finally {
    await h.controller.shutdown();
  }
});

test("quitting or disposing makes presses inert, and a failing effect is contained", async () => {
  const h = harness();
  try {
    h.env.quitting = true;
    assert.equal(await h.shortcut.press({ mode: "open" }), "ignored");
    assert.deepEqual(h.calls, []);
    h.env.quitting = false;

    const logs = [];
    const broken = createQuickBubbleShortcut({
      state: () => { throw new Error("window gone"); },
      log: (line) => logs.push(line),
    });
    assert.equal(await broken.press(), "failed");
    assert.match(logs[0], /Quick Bubble shortcut failed: window gone/);

    h.shortcut.dispose();
    assert.equal(await h.shortcut.press({ mode: "open" }), "ignored");
    assert.deepEqual(h.calls, []);
    assert.equal(h.controller.snapshot().quickBubbleOpen, false);
  } finally {
    await h.controller.shutdown();
  }
});

test("opening while Cursor is missing stays UI-only and shows the existing state", async () => {
  const h = harness();
  try {
    // A CLI that is not installed is only discovered by a send; the shortcut must not trigger one.
    h.controller.cli = { ...h.controller.cli, available: false };
    assert.equal(await h.shortcut.press(), "opened");
    const snapshot = h.controller.snapshot();
    assert.equal(snapshot.quickBubbleOpen, true);
    assert.equal(snapshot.cli.available, false);
    assert.equal(snapshot.setup, null);
    assert.equal(h.agent.spawnCount, 0);
  } finally {
    await h.controller.shutdown();
  }
});

test("neither the shortcut nor a click resizes the pet window when the bubble opens or closes (Issue #42)", async () => {
  const h = harness();
  try {
    await h.presence.summon({ source: "startup", activate: false });
    const fixed = { ...h.win.bounds };
    h.calls.length = 0;
    // Shortcut: open, close, open, close.
    for (let index = 0; index < 4; index += 1) await h.shortcut.press();
    // A click on Dinosaurio and Esc go through the pet window's own route.
    await dispatchIpc(h.controller, "set-quick-bubble", { open: true });
    await dispatchIpc(h.controller, "set-quick-bubble", { open: false });
    // Panel and back, by shortcut.
    await dispatchIpc(h.controller, "set-quick-bubble", { open: true });
    h.openPanel();
    assert.equal(await h.shortcut.press(), "switched");
    assert.equal(count(h.calls, "pet:setBounds"), 0, "no native move or resize at any step");
    assert.deepEqual(h.win.bounds, fixed);
    assert.ok(count(h.calls, "summon") >= 3, "the shortcut still summoned (raised) him every time it opened");
  } finally {
    await h.controller.shutdown();
  }
});

test("a focus request made before the pet page has loaded waits for it (startup race)", () => {
  const sent = [];
  let open = true;
  const focus = createComposerFocusRequest({ send: () => sent.push("focus"), isOpen: () => open });
  // The window exists but its page has not loaded: Electron would drop a message now.
  focus.loading();
  focus.request();
  assert.deepEqual(sent, []);
  assert.equal(focus.pending, true);
  focus.loaded();
  assert.deepEqual(sent, ["focus"], "delivered once the page can receive it");
  assert.equal(focus.pending, false);
  // Once loaded, requests go straight through.
  focus.request();
  assert.deepEqual(sent, ["focus", "focus"]);
  // A reload holds requests again, and a held request for a bubble closed meanwhile is dropped.
  focus.loading();
  focus.request();
  open = false;
  focus.loaded();
  assert.deepEqual(sent, ["focus", "focus"]);
  assert.equal(focus.pending, false);
});

test("several requests while loading collapse into one delivery", () => {
  const sent = [];
  const focus = createComposerFocusRequest({ send: () => sent.push("focus"), isOpen: () => true });
  focus.request();
  focus.request();
  focus.request();
  assert.deepEqual(sent, [], "a fresh requester is not ready until the page reports loaded");
  focus.loaded();
  focus.loaded();
  assert.deepEqual(sent, ["focus"]);
});
