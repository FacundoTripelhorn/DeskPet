import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { nearRect, rendererLayout, sameLayout } from "./pet-window-layout.mjs";
import { watchDisplays } from "./window-watch.mjs";

const RECT = { x: 10, y: 20, width: 300, height: 200 };

test("nearRect allows DIP rounding but not a real move", () => {
  assert.equal(nearRect(RECT, { ...RECT, x: 12, height: 198 }), true);
  assert.equal(nearRect(RECT, { ...RECT, x: 13 }), false);
  assert.equal(nearRect(RECT, null), false);
});

test("sameLayout compares what the renderer draws, and rendererLayout copies only that", () => {
  const bubble = { placement: /** @type {const} */ ("above"), offsetX: 4 };
  const layout = { bounds: RECT, catOffset: { x: 0, y: 0 }, bubble, quick: null };
  assert.equal(sameLayout(layout, { bubble: { ...bubble }, quick: null }), true);
  assert.equal(sameLayout(layout, { bubble: { ...bubble, offsetX: 5 }, quick: null }), false);
  assert.equal(sameLayout(null, layout), false);
  const sent = rendererLayout(layout);
  assert.deepEqual(sent, { bubble, quick: null });
  assert.notEqual(sent.bubble, bubble, "a copy, never the presence's own object");
  assert.equal("bounds" in sent, false);
});

test("watchDisplays reports each display event, logs a failure, and stops cleanly", () => {
  const screen = new EventEmitter();
  /** @type {string[]} */
  const seen = [];
  /** @type {string[]} */
  const logged = [];
  const stop = watchDisplays(/** @type {Parameters<typeof watchDisplays>[0]} */ (/** @type {unknown} */ (screen)), (event) => {
    seen.push(event);
    if (event === "display-removed") throw new Error("no displays");
  }, (message) => logged.push(message));
  screen.emit("display-added");
  screen.emit("display-removed");
  assert.deepEqual(seen, ["display-added", "display-removed"]);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /display-removed: no displays/);
  stop();
  screen.emit("display-metrics-changed");
  assert.equal(seen.length, 2);
  assert.equal(screen.listenerCount("display-added"), 0);
});
