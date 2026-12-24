import assert from "node:assert/strict";
import test from "node:test";
import { FRAME_HEIGHT } from "../pet/catalog.mjs";
import { PET_WINDOW_HEIGHT, QUICK_REACH } from "./geometry.mjs";
import { Placement, petLayout } from "./window-layout.mjs";

const workArea = { x: 0, y: 0, width: 1920, height: 1080 };

test("neither bubble can cover a jump or a prop, even when the clip changes while open", () => {
  for (const [y, expected] of [[10, Placement.BELOW], [600, Placement.ABOVE]]) {
    const cat = { x: 500, y };
    const closed = petLayout(cat, { workArea });
    for (const flags of [{ quick: true }, { bubble: true }]) {
      const layout = petLayout(cat, { workArea, ...flags });
      const place = layout.quick ?? layout.bubble;
      assert.equal(place.placement, expected);
      assert.ok(place.inset >= FRAME_HEIGHT + QUICK_REACH);
      assert.deepEqual(layout.bounds, closed.bounds);
      assert.deepEqual(layout.catOffset, closed.catOffset);
    }
  }
});

test("the fixed window fits the Windows visual desktop at 720 DIP", () => {
  const height = 720;
  assert.ok(PET_WINDOW_HEIGHT <= height);
  const area = { ...workArea, height };
  for (const y of [0, height - FRAME_HEIGHT]) {
    const { bounds, quick } = petLayout({ x: 300, y }, { quick: true, workArea: area });
    assert.equal(bounds.height, PET_WINDOW_HEIGHT);
    assert.ok(quick.inset >= FRAME_HEIGHT + QUICK_REACH);
  }
});
