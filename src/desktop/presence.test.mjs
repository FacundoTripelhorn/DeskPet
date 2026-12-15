import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { FRAME_HEIGHT, FRAME_WIDTH } from "../pet/catalog.mjs";
import {
  CAT_BODY,
  QUICK_MAX_HEIGHT,
  QUICK_WIDTH,
  bodyRect,
  containsRect,
  displayMatching,
  displayNearestPoint,
  isReachable,
} from "./geometry.mjs";
import { defaultCatPosition, relativeIn } from "./placement.mjs";
import { quickBubbleRect } from "./window-layout.mjs";
import { PetPresence, catFromBounds } from "./presence.mjs";
import { watchTopmost } from "./window-watch.mjs";

const display = (id, x, y, width, height, taskbar = 48) => ({
  id,
  scaleFactor: 1,
  bounds: { x, y, width, height },
  workArea: { x, y, width, height: height - taskbar },
});

const PRIMARY = display(1, 0, 0, 1920, 1080);
const LEFT = display(2, -1920, 0, 1920, 1080, 0);

function fakeScreen(displays, cursor = { x: 960, y: 540 }) {
  const screen = new EventEmitter();
  screen.displays = displays;
  screen.cursor = cursor;
  screen.getAllDisplays = () => screen.displays;
  screen.getPrimaryDisplay = () => screen.displays.find((item) => item.id === PRIMARY.id) ?? screen.displays[0];
  screen.getDisplayMatching = (rect) => displayMatching(rect, screen.displays);
  screen.getDisplayNearestPoint = (point) => displayNearestPoint(point, screen.displays);
  screen.getCursorScreenPoint = () => ({ ...screen.cursor });
  return screen;
}

function fakeWindow(bounds = { x: 0, y: 0, width: 10, height: 10 }) {
  const win = new EventEmitter();
  Object.assign(win, {
    bounds: { ...bounds },
    visible: true,
    minimized: false,
    topmost: true,
    destroyed: false,
    calls: [],
    isDestroyed: () => win.destroyed,
    getBounds: () => ({ ...win.bounds }),
    setBounds(next) {
      win.calls.push("setBounds");
      win.bounds = { ...next };
    },
    isMinimized: () => win.minimized,
    restore() {
      win.calls.push("restore");
      win.minimized = false;
    },
    isVisible: () => win.visible,
    isFocused: () => false,
    show() {
      win.calls.push("show");
      win.visible = true;
    },
    showInactive() {
      win.calls.push("showInactive");
      win.visible = true;
    },
    hide() {
      win.calls.push("hide");
      win.visible = false;
    },
    moveTop() {
      win.calls.push("moveTop");
    },
    setAlwaysOnTop(flag, level) {
      win.calls.push(`setAlwaysOnTop:${flag}:${level}`);
      win.topmost = flag;
    },
    isAlwaysOnTop: () => win.topmost,
  });
  return win;
}

function harness({ displays = [PRIMARY], record = null, cursor } = {}) {
  const screen = fakeScreen(displays, cursor);
  const state = { win: fakeWindow(), saves: [], layouts: [], moved: [], hiddenChanges: [], logs: [], created: 0, closed: false };
  const store = {
    save: (item) => state.saves.push(item),
    close: async () => {
      state.closed = true;
    },
  };
  const presence = new PetPresence({
    screen,
    store,
    topmostLevel: "pop-up-menu",
    getWindow: () => state.win,
    ensureWindow: async () => {
      if (!state.win || state.win.isDestroyed()) {
        state.created += 1;
        state.win = fakeWindow(presence.bounds());
      }
      return state.win;
    },
    sendLayout: (layout) => state.layouts.push(layout),
    onCatMoved: (cat) => state.moved.push(cat),
    onHiddenChange: (hidden, source) => state.hiddenChanges.push([hidden, source]),
    log: (line) => state.logs.push(line),
  });
  const bounds = presence.restore(record);
  state.win.bounds = { ...bounds };
  return { presence, screen, state };
}

const onScreen = (cat, displays) => isReachable(cat, displays);

test("restore without a saved record uses the first-run corner", () => {
  const { presence } = harness();
  assert.deepEqual(presence.catPosition(), defaultCatPosition(PRIMARY.workArea));
});

test("an invalid or stale saved position is validated against current displays", () => {
  const record = { version: 1, cat: { x: -1200, y: 500 }, displayId: LEFT.id, relative: { x: 0.4, y: 0.6 } };
  const { presence } = harness({ record });
  assert.ok(containsRect(PRIMARY.workArea, bodyRect(presence.catPosition())));
  assert.equal(presence.displaced, true);
  assert.equal(presence.intent.displayId, LEFT.id, "the remembered monitor is kept for when it returns");
});

test("dragging past the edge is clamped and saved", () => {
  const { presence, state } = harness();
  const placed = presence.moveTo({ x: 4000, y: 300 });
  assert.ok(onScreen(placed, [PRIMARY]));
  assert.equal(placed.y, 300);
  assert.deepEqual(catFromBounds(state.win.bounds), placed);
  assert.deepEqual(state.saves.at(-1).cat, placed);
});

test("speech-preview resize keeps the cat still and does not loop", () => {
  const { presence, state } = harness();
  const cat = presence.catPosition();
  const before = state.layouts.length;
  assert.equal(presence.setBubble(true), true);
  assert.equal(presence.setBubble(true), false, "a repeated snapshot is a no-op");
  assert.deepEqual(catFromBounds(state.win.bounds), cat);
  assert.equal(state.layouts.length, before + 1);
  assert.equal(state.layouts.at(-1).bubble.placement, "above");
  presence.setBubble(false);
  assert.deepEqual(catFromBounds(state.win.bounds), cat);
  assert.deepEqual(state.layouts.at(-1), { bubble: null, quick: null });
  assert.deepEqual(presence.catPosition(), cat);
  assert.deepEqual(state.moved, [], "bubble changes never publish a new pet position");
  assert.equal(state.saves.length, 0, "bubble changes are not saved");
});

test("a bubble near the top edge goes below the cat without moving him", () => {
  const { presence, state } = harness();
  const cat = presence.moveTo({ x: 800, y: -CAT_BODY.y });
  presence.setBubble(true);
  assert.equal(state.layouts.at(-1).bubble.placement, "below");
  assert.deepEqual(catFromBounds(state.win.bounds), cat);
});

test("disconnecting his monitor relocates him; reconnecting brings him back", () => {
  const { presence, screen, state } = harness({ displays: [PRIMARY, LEFT] });
  presence.attach();
  const spot = presence.moveTo({ x: -900, y: 600 });
  screen.displays = [PRIMARY];
  screen.emit("display-removed");
  assert.ok(containsRect(PRIMARY.workArea, bodyRect(presence.catPosition())));
  assert.equal(presence.displaced, true);
  assert.equal(state.moved.length, 1);
  screen.displays = [PRIMARY, LEFT];
  screen.emit("display-added");
  assert.deepEqual(presence.catPosition(), spot);
  assert.equal(presence.displaced, false);
});

test("work-area and resolution changes keep him reachable; unrelated changes do not move him", () => {
  const { presence, screen, state } = harness();
  presence.attach();
  const cat = presence.catPosition();
  screen.emit("display-metrics-changed");
  assert.deepEqual(presence.catPosition(), cat);
  assert.equal(state.moved.length, 0);

  screen.displays = [display(1, 0, 0, 1920, 1080, 240)];
  screen.emit("display-metrics-changed");
  assert.ok(containsRect(screen.displays[0].workArea, bodyRect(presence.catPosition())));

  screen.displays = [display(1, 0, 0, 1280, 720)];
  screen.emit("display-metrics-changed");
  const rel = relativeIn(presence.catPosition(), screen.displays[0].workArea);
  assert.ok(rel.x > 0.95 && rel.y > 0.9, "still in the bottom-right corner");

  screen.displays = [PRIMARY];
  screen.emit("display-metrics-changed");
  assert.deepEqual(presence.catPosition(), cat, "back to the remembered spot");
});

test("summon on a covered pet reasserts topmost and raises him without moving", async () => {
  const { presence, state } = harness();
  const cat = presence.catPosition();
  state.win.topmost = false;
  state.win.calls = [];
  const result = await presence.summon({ source: "tray" });
  assert.equal(result.ok, true);
  assert.equal(result.moved, false);
  assert.equal(result.topmostBefore, false);
  assert.equal(result.topmostAfter, true);
  assert.deepEqual(state.win.calls, ["setAlwaysOnTop:true:pop-up-menu", "show", "setBounds", "moveTop"]);
  assert.deepEqual(presence.catPosition(), cat);
  assert.equal(state.saves.length, 0);
});

test("summon puts a window that was moved off the desktop back at his spot", async () => {
  const { presence, state } = harness();
  const cat = presence.catPosition();
  state.win.bounds = { ...state.win.bounds, x: 30000, y: 30000 };
  const result = await presence.summon({ source: "shortcut" });
  assert.equal(result.windowOffscreen, true);
  assert.equal(result.relocated, false);
  assert.equal(result.moved, false);
  assert.deepEqual(catFromBounds(state.win.bounds), cat);
});

test("summon relocates him to the cursor's monitor when his spot is on no display", async () => {
  const { presence, screen, state } = harness({ displays: [PRIMARY, LEFT], cursor: { x: -800, y: 400 } });
  screen.displays = [LEFT];
  const result = await presence.summon({ source: "shortcut" });
  assert.equal(result.relocated, true);
  assert.equal(result.moved, true);
  const cat = presence.catPosition();
  assert.deepEqual(cat, defaultCatPosition(LEFT.workArea));
  assert.deepEqual(catFromBounds(state.win.bounds), cat);
  assert.deepEqual(state.moved.at(-1), cat);
  assert.deepEqual(state.saves.at(-1).cat, cat);
});

test("summon pulls a partly visible spot back to the nearest edge", async () => {
  const { presence, screen } = harness();
  presence.moveTo({ x: 1100, y: 500 });
  screen.displays = [display(1, 0, 0, 1200, 1080)];
  assert.ok(bodyRect(presence.catPosition()).x < 1200, "part of the body is still on screen");
  const result = await presence.summon({ source: "tray" });
  assert.equal(result.relocated, true);
  assert.equal(bodyRect(presence.catPosition()).x + CAT_BODY.width, 1200);
  assert.equal(presence.catPosition().y, 500);
});

test("bounds rounded by the OS do not cause repeated resizes or drift", async () => {
  const { presence, state } = harness();
  const cat = presence.catPosition();
  state.win.bounds = { ...state.win.bounds, x: state.win.bounds.x + 2, width: state.win.bounds.width + 3 };
  state.win.calls = [];
  for (let index = 0; index < 5; index++) presence.setBubble(false);
  assert.deepEqual(state.win.calls, []);
  await presence.summon({ source: "tray" });
  await presence.summon({ source: "tray" });
  assert.deepEqual(presence.catPosition(), cat);
  assert.deepEqual(state.moved, []);
});

test("repeated recovery requests share one run and are idempotent", async () => {
  const { presence, state } = harness();
  state.win.destroyed = true;
  const [first, second] = await Promise.all([
    presence.summon({ source: "tray" }),
    presence.summon({ source: "shortcut" }),
  ]);
  assert.equal(first, second);
  assert.equal(state.created, 1, "one window is recreated, not two");
  const bounds = { ...state.win.bounds };
  state.win.calls = [];
  const again = await presence.summon({ source: "shortcut" });
  const third = await presence.summon({ source: "shortcut" });
  assert.equal(again.moved, false);
  assert.equal(third.moved, false);
  assert.deepEqual(state.win.bounds, bounds);
  assert.equal(state.win.calls.filter((call) => call === "show").length, 2);
  assert.equal(state.saves.length, 0, "nothing new to remember");
});

test("summon restores a minimized window; an inactive summon does not take focus", async () => {
  const { presence, state } = harness();
  state.win.minimized = true;
  state.win.visible = false;
  state.win.calls = [];
  await presence.summon({ source: "tray", activate: false });
  assert.deepEqual(state.win.calls, ["restore", "setAlwaysOnTop:true:pop-up-menu", "showInactive", "setBounds", "moveTop"]);
});

test("summon reports an unavailable window instead of throwing", async () => {
  const { presence, state } = harness();
  presence.ensureWindow = async () => null;
  state.win = null;
  const result = await presence.summon({ source: "tray" });
  assert.equal(result.ok, false);
  assert.match(state.logs.at(-1), /unavailable/);
});

test("hide puts him away in place and remembers it; repeated hides are no-ops", () => {
  const { presence, state } = harness();
  const cat = presence.catPosition();
  state.win.calls = [];
  const result = presence.hide({ source: "tray" });
  assert.deepEqual(result, { ok: true, action: "hide", source: "tray", changed: true });
  assert.equal(presence.isHidden(), true);
  assert.equal(state.win.visible, false);
  assert.deepEqual(state.win.calls, ["hide"], "no move, no topmost change, no focus");
  assert.deepEqual(state.hiddenChanges, [[true, "tray"]]);
  assert.equal(state.saves.at(-1).hidden, true);
  assert.deepEqual(state.saves.at(-1).cat, cat);
  assert.equal(presence.hide({ source: "shortcut" }).changed, false);
  assert.equal(state.saves.length, 1);
  assert.deepEqual(state.hiddenChanges.length, 1);
  assert.deepEqual(presence.catPosition(), cat);
});

test("summon shows a hidden pet at his spot and remembers he is shown", async () => {
  const { presence, state } = harness();
  const cat = presence.catPosition();
  presence.hide({ source: "tray" });
  state.win.calls = [];
  const result = await presence.summon({ source: "tray" });
  assert.equal(result.wasHidden, true);
  assert.equal(result.moved, false);
  assert.equal(presence.isHidden(), false);
  assert.equal(state.win.visible, true);
  assert.deepEqual(state.win.calls, ["setAlwaysOnTop:true:pop-up-menu", "show", "setBounds", "moveTop"]);
  assert.deepEqual(state.hiddenChanges.at(-1), [false, "tray"]);
  assert.equal(state.saves.at(-1).hidden, false);
  assert.deepEqual(presence.catPosition(), cat);
});

test("an inactive summon (Open Conversation) shows a hidden pet without taking focus", async () => {
  const { presence, state } = harness();
  presence.hide({ source: "tray" });
  state.win.calls = [];
  await presence.summon({ source: "tray-conversation", activate: false });
  assert.deepEqual(state.win.calls, ["setAlwaysOnTop:true:pop-up-menu", "showInactive", "setBounds", "moveTop"]);
  assert.equal(presence.isHidden(), false);
});

test("bubble and display changes while hidden never show him", () => {
  const { presence, screen, state } = harness({ displays: [PRIMARY, LEFT] });
  presence.attach();
  presence.moveTo({ x: -900, y: 600 });
  presence.hide({ source: "tray" });
  state.win.calls = [];
  presence.setBubble(true);
  presence.setBubble(false);
  screen.displays = [PRIMARY];
  screen.emit("display-removed");
  assert.equal(state.win.visible, false);
  assert.equal(state.win.calls.some((call) => call === "show" || call === "showInactive" || call === "moveTop"), false);
  assert.ok(containsRect(PRIMARY.workArea, bodyRect(presence.catPosition())), "still relocated for when he is shown");
  assert.equal(presence.isHidden(), true);
});

test("the shortcut toggles: shown hides, hidden summons", async () => {
  const { presence, state } = harness();
  const hidden = await presence.toggle({ source: "shortcut" });
  assert.equal(hidden.action, "hide");
  assert.equal(state.win.visible, false);
  const shown = await presence.toggle({ source: "shortcut" });
  assert.equal(shown.action, "summon");
  assert.equal(shown.ok, true);
  assert.equal(shown.wasHidden, true);
  assert.equal(state.win.visible, true);
  assert.deepEqual(state.hiddenChanges, [[true, "shortcut"], [false, "shortcut"]]);
});

test("the shortcut summons instead of hiding when he is minimized, off-screen, or gone", async () => {
  const cases = [
    (state) => {
      state.win.minimized = true;
    },
    (state) => {
      state.win.bounds = { ...state.win.bounds, x: 30000, y: 30000 };
    },
    (state) => {
      state.win.visible = false;
    },
    (state) => {
      state.win.destroyed = true;
    },
  ];
  for (const breakIt of cases) {
    const { presence, state } = harness();
    breakIt(state);
    const result = await presence.toggle({ source: "shortcut" });
    assert.equal(result.action, "summon");
    assert.equal(result.ok, true);
    assert.equal(state.win.visible, true);
    assert.equal(presence.isHidden(), false);
  }
});

test("a covered but visible pet is hidden by the shortcut; the tray still raises him", async () => {
  const { presence, state } = harness();
  state.win.topmost = false;
  assert.equal((await presence.toggle({ source: "shortcut" })).action, "hide");
  const raised = await presence.summon({ source: "tray" });
  assert.equal(raised.topmostAfter, true);
  assert.equal(state.win.visible, true);
});

test("a press during a running summon joins it instead of hiding", async () => {
  const { presence, state } = harness();
  presence.hide({ source: "tray" });
  const summoning = presence.summon({ source: "tray" });
  const pressed = await presence.toggle({ source: "shortcut" });
  assert.equal(pressed.action, "summon");
  assert.equal(pressed.source, (await summoning).source);
  assert.equal(state.win.visible, true);
  assert.equal(presence.isHidden(), false);
});

test("a remembered hidden state is restored, and can be forgotten when nothing could show him", () => {
  const record = { version: 1, cat: { x: 1500, y: 800 }, displayId: PRIMARY.id, relative: { x: 0.8, y: 0.8 }, hidden: true };
  const { presence, state } = harness({ record });
  assert.equal(presence.isHidden(), true);
  assert.equal(presence.forgetHidden("no tray icon or shortcut"), true);
  assert.equal(presence.isHidden(), false);
  assert.equal(state.saves.at(-1).hidden, false);
  assert.deepEqual(state.hiddenChanges, [[false, "startup"]]);
  assert.equal(presence.forgetHidden("again"), false);
  assert.equal(harness().presence.isHidden(), false, "first run is shown");
});

test("reset returns him to the primary corner from another monitor", () => {
  const { presence, state } = harness({ displays: [PRIMARY, LEFT] });
  presence.moveTo({ x: -900, y: 600 });
  const cat = presence.reset();
  assert.deepEqual(cat, defaultCatPosition(PRIMARY.workArea));
  assert.deepEqual(state.moved.at(-1), cat);
  assert.deepEqual(state.saves.at(-1).cat, cat);
});

test("dispose removes display listeners and flushes the store", async () => {
  const { presence, screen, state } = harness();
  presence.attach();
  presence.attach();
  assert.equal(screen.listenerCount("display-removed"), 1, "attach is not duplicated");
  await presence.dispose();
  for (const name of ["display-added", "display-removed", "display-metrics-changed"]) {
    assert.equal(screen.listenerCount(name), 0);
  }
  assert.equal(state.closed, true);
});

test("catFromBounds reads the cat back from any layout", () => {
  const cat = { x: 321, y: 456 };
  const { presence } = harness();
  presence.cat = cat;
  for (const [bubble, quick] of [[false, false], [true, false], [false, true], [true, true]]) {
    presence.bubble = bubble;
    presence.quick = quick;
    const layout = presence.computeLayout();
    assert.deepEqual(catFromBounds(layout.bounds), cat);
  }
  assert.equal(FRAME_WIDTH % 2, 0);
  assert.ok(FRAME_HEIGHT > 0);
});

test("the topmost watcher reasserts once per lost event and never loops", () => {
  const win = fakeWindow();
  const logs = [];
  const watcher = watchTopmost(win, { name: "Pet window", level: "pop-up-menu", log: (line) => logs.push(line) });
  win.emit("focus");
  win.emit("blur");
  assert.deepEqual(win.calls, []);
  win.topmost = false;
  win.emit("blur");
  assert.deepEqual(win.calls, ["setAlwaysOnTop:true:pop-up-menu"]);
  assert.match(logs[0], /lost always-on-top after blur/);
  win.emit("focus");
  assert.equal(win.calls.length, 1, "nothing to do once topmost is back");
  win.visible = false;
  win.topmost = false;
  watcher.check("passthrough-on");
  assert.equal(win.calls.length, 1, "a hidden window is left alone");
  watcher.dispose();
  for (const name of ["focus", "blur", "show"]) assert.equal(win.listenerCount(name), 0);
});

// ---- Quick Bubble ----

test("the Quick Bubble opens and closes without moving or resizing the native window", () => {
  const { presence, state } = harness();
  presence.apply();
  const cat = presence.catPosition();
  const fixed = { ...state.win.bounds };
  state.win.calls.length = 0;
  const before = state.layouts.length;
  assert.equal(presence.setQuickBubble(true), true);
  assert.equal(presence.setQuickBubble(true), false, "a repeated snapshot is a no-op");
  assert.equal(state.layouts.length, before + 1);
  const layout = state.layouts.at(-1);
  assert.equal(layout.bubble, null);
  assert.equal(layout.quick.placement, "above");
  assert.ok(state.win.bounds.height >= QUICK_MAX_HEIGHT + CAT_BODY.height, "room for the tallest bubble was already there");
  assert.deepEqual(catFromBounds(state.win.bounds), cat, "the cat did not move");
  assert.deepEqual(presence.catPosition(), cat);
  const rect = quickBubbleRect(presence.layout);
  assert.equal(rect.width, QUICK_WIDTH);
  assert.ok(containsRect(PRIMARY.workArea, rect));
  assert.ok(containsRect(state.win.bounds, rect));
  assert.equal(presence.setQuickBubble(false), true);
  assert.deepEqual(state.layouts.at(-1), { bubble: null, quick: null });
  assert.deepEqual(state.win.bounds, fixed);
  assert.deepEqual(state.win.calls, [], "no setBounds, show, or any other native call");
});

test("no bubble transition touches the native window: preview, Quick Bubble, and back", () => {
  for (const spot of [null, { x: 800, y: -CAT_BODY.y }, { x: -CAT_BODY.x, y: 500 }, { x: 1920 - CAT_BODY.x - CAT_BODY.width, y: 500 }]) {
    const { presence, state } = harness();
    if (spot) presence.moveTo(spot);
    else presence.apply();
    const fixed = { ...state.win.bounds };
    state.win.calls.length = 0;
    // The panel opening closes the bubble and the preview; a finished reply shows the preview.
    for (const flags of [
      { preview: true, quick: false },
      { preview: false, quick: true },
      { preview: true, quick: true },
      { preview: false, quick: false },
      { preview: false, quick: true },
      { preview: true, quick: false },
      { preview: false, quick: false },
    ]) presence.setBubbles(flags);
    assert.deepEqual(state.win.calls, [], `native calls at ${JSON.stringify(spot)}`);
    assert.deepEqual(state.win.bounds, fixed);
  }
});

test("a repeated summon does not re-set bounds that already match, but recovers a moved window", () => {
  const { presence, state } = harness();
  presence.apply();
  state.win.calls.length = 0;
  return presence.summon({ source: "quick-bubble-shortcut", activate: false }).then(async () => {
    assert.equal(state.win.calls.includes("setBounds"), false, "nothing to fix, so no native resize");
    // Within DIP rounding of where it should be: still left alone.
    state.win.bounds = { ...state.win.bounds, x: state.win.bounds.x + 1, height: state.win.bounds.height - 1 };
    state.win.calls.length = 0;
    await presence.summon({ source: "tray" });
    assert.equal(state.win.calls.includes("setBounds"), false);
    // Something else really moved it: summon puts it back.
    state.win.bounds = { ...state.win.bounds, x: state.win.bounds.x + 300 };
    state.win.calls.length = 0;
    await presence.summon({ source: "tray" });
    assert.equal(state.win.calls.includes("setBounds"), true);
    assert.deepEqual(catFromBounds(state.win.bounds), presence.catPosition());
  });
});

test("the Quick Bubble flips below a cat at the top edge without moving him", () => {
  const { presence, state } = harness();
  const cat = presence.moveTo({ x: 800, y: -CAT_BODY.y });
  presence.setQuickBubble(true);
  assert.equal(state.layouts.at(-1).quick.placement, "below");
  assert.deepEqual(catFromBounds(state.win.bounds), cat);
  assert.ok(containsRect(PRIMARY.workArea, quickBubbleRect(presence.layout)));
});

test("the Quick Bubble wins over the reply preview, and the preview returns when it closes", () => {
  const { presence, state } = harness();
  presence.setBubbles({ preview: true, quick: true });
  assert.equal(state.layouts.at(-1).bubble, null);
  assert.ok(state.layouts.at(-1).quick);
  presence.setBubbles({ preview: true, quick: false });
  assert.ok(state.layouts.at(-1).bubble);
  assert.equal(state.layouts.at(-1).quick, null);
  assert.equal(presence.setBubbles({ preview: true, quick: false }), false);
});

test("dragging with the Quick Bubble open keeps the bubble anchored to the moved cat and on screen", () => {
  const { presence, state } = harness();
  presence.setQuickBubble(true);
  for (const target of [{ x: 10, y: 400 }, { x: 1800, y: 400 }, { x: 900, y: -50 }, { x: 900, y: 2000 }]) {
    const placed = presence.moveTo(target);
    assert.deepEqual(catFromBounds(state.win.bounds), placed);
    assert.ok(containsRect(PRIMARY.workArea, quickBubbleRect(presence.layout)), JSON.stringify(target));
  }
});

test("a monitor change with the Quick Bubble open relocates the cat and re-anchors the bubble", () => {
  const { presence, screen, state } = harness({ displays: [PRIMARY, LEFT] });
  presence.attach();
  presence.moveTo({ x: -900, y: 600 });
  presence.setQuickBubble(true);
  assert.ok(containsRect(LEFT.workArea, quickBubbleRect(presence.layout)));
  screen.displays = [PRIMARY];
  screen.emit("display-removed");
  assert.ok(containsRect(PRIMARY.workArea, bodyRect(presence.catPosition())));
  assert.ok(containsRect(PRIMARY.workArea, quickBubbleRect(presence.layout)), "bubble follows him to the remaining monitor");
  assert.deepEqual(catFromBounds(state.win.bounds), presence.catPosition());
  // A resolution / DPI change reflows it inside the new work area.
  screen.displays = [{ ...display(1, 0, 0, 1280, 720), scaleFactor: 1.5 }];
  screen.emit("display-metrics-changed");
  assert.ok(containsRect(screen.displays[0].workArea, quickBubbleRect(presence.layout)));
});

test("the Quick Bubble never shows a hidden pet and is not part of recovery", () => {
  const { presence, state } = harness();
  presence.hide({ source: "tray" });
  state.win.calls = [];
  presence.setQuickBubble(true);
  presence.setQuickBubble(false);
  assert.equal(state.win.visible, false);
  assert.equal(state.win.calls.some((call) => call === "show" || call === "showInactive" || call === "moveTop"), false);
});

test("catFromBounds reads the cat back from every Quick Bubble layout", () => {
  const { presence } = harness();
  for (const cat of [{ x: 321, y: 456 }, { x: 321, y: -10 }, { x: -10, y: 456 }]) {
    presence.cat = cat;
    presence.quick = true;
    const layout = presence.computeLayout();
    assert.deepEqual(catFromBounds(layout.bounds, layout), cat);
  }
});
