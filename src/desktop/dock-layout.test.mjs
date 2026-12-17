import assert from "node:assert/strict";
import test from "node:test";
import { CAT_BODY, bodyRect, containsRect } from "./geometry.mjs";
import { DOCK_CAT_GAP, DOCK_WIDTH, DockEdge, dockLayout, nearestDockEdge } from "./dock-layout.mjs";

const AREA = { x: 0, y: 0, width: 1920, height: 1032 };
const SECOND = { x: -1280, y: 200, width: 1280, height: 984 };
const NARROW = { x: 0, y: 0, width: 400, height: 700 };
const LEFT_SPOT = { x: 100, y: 500 };
const RIGHT_SPOT = { x: 1500, y: 300 };

test("the panel docks to the work-area edge nearest his body", () => {
  assert.equal(nearestDockEdge(LEFT_SPOT, AREA), DockEdge.LEFT);
  assert.equal(nearestDockEdge(RIGHT_SPOT, AREA), DockEdge.RIGHT);
});

test("docked: full work-area height, 420 wide, flush with the edge", () => {
  const right = dockLayout(RIGHT_SPOT, AREA);
  assert.deepEqual(right.panel, { x: AREA.width - DOCK_WIDTH, y: AREA.y, width: DOCK_WIDTH, height: AREA.height });
  const left = dockLayout(LEFT_SPOT, AREA);
  assert.deepEqual(left.panel, { x: AREA.x, y: AREA.y, width: DOCK_WIDTH, height: AREA.height });
});

test("he sits on the work area's bottom just outside the panel's inner edge, never under it", () => {
  for (const [spot, area] of [[RIGHT_SPOT, AREA], [LEFT_SPOT, AREA], [{ x: -300, y: 400 }, SECOND]]) {
    const { edge, panel, cat } = dockLayout(spot, area);
    const body = bodyRect(cat);
    assert.ok(containsRect(area, body), "his body stays inside the work area, so he can be clicked");
    assert.equal(body.y + body.height, area.y + area.height, "standing on the taskbar's edge");
    if (edge === DockEdge.RIGHT) assert.equal(body.x + body.width + DOCK_CAT_GAP, panel.x);
    else assert.equal(body.x, panel.x + panel.width + DOCK_CAT_GAP);
  }
});

test("a work area too narrow for both keeps him reachable and narrows the panel", () => {
  const { panel, cat } = dockLayout({ x: 200, y: 100 }, NARROW);
  assert.ok(panel.width < DOCK_WIDTH);
  assert.ok(containsRect(NARROW, bodyRect(cat)));
  assert.equal(panel.width + DOCK_CAT_GAP + CAT_BODY.width, NARROW.width);
});
