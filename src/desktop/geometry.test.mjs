import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { decodePng } from "../../scripts/png-rgba.mjs";
import { CLIPS, FRAME_HEIGHT, FRAME_WIDTH } from "../pet/catalog.mjs";
import {
  BUBBLE_EDGE,
  BUBBLE_WIDTH,
  CAT_BODY,
  DEFAULT_INSET,
  PET_HEIGHT,
  PET_WIDTH,
  bodyRect,
  containsRect,
  defaultCatPosition,
  displayMatching,
  fromRelative,
  isReachable,
  nearestReachable,
  panelBounds,
  panelShellLayout,
  petLayout,
  relativeIn,
  resolvePlacement,
} from "./geometry.mjs";

const display = (id, x, y, width, height, { taskbar = 48, scaleFactor = 1 } = {}) => ({
  id,
  scaleFactor,
  bounds: { x, y, width, height },
  workArea: { x, y, width, height: height - taskbar },
});

const PRIMARY = display(1, 0, 0, 1920, 1080);
const LEFT = display(2, -1920, 0, 1920, 1080, { taskbar: 0 });
const PANEL = { width: 380, height: 560 };

const insideWorkArea = (cat, area) => containsRect(area, bodyRect(cat));

test("the cat body box covers every idle frame's opaque pixels", () => {
  const spriteDir = join(dirname(fileURLToPath(import.meta.url)), "../pet/sprites/dinosaurio");
  const box = { x: CAT_BODY.x, y: CAT_BODY.y, width: CAT_BODY.width, height: CAT_BODY.height };
  assert.ok(containsRect({ x: 0, y: 0, width: FRAME_WIDTH, height: FRAME_HEIGHT }, box));
  for (const frame of CLIPS.idle.frames) {
    const image = decodePng(readFileSync(join(spriteDir, frame.file)));
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < image.width; x++) {
        if (image.rgba[(y * image.width + x) * 4 + 3] <= 24) continue;
        assert.ok(
          x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height,
          `${frame.file} has an opaque pixel at ${x},${y} outside CAT_BODY`,
        );
      }
    }
  }
});

test("first-run placement matches the previous bottom-right window spot", () => {
  const cat = defaultCatPosition(PRIMARY.workArea);
  const layout = petLayout(cat);
  assert.deepEqual(layout.bounds, {
    x: 1920 - DEFAULT_INSET - PET_WIDTH,
    y: 1080 - 48 - DEFAULT_INSET - PET_HEIGHT,
    width: PET_WIDTH,
    height: PET_HEIGHT,
  });
  assert.ok(insideWorkArea(cat, PRIMARY.workArea));
});

test("a window outside the desktop is pulled back to the nearest work area", () => {
  for (const lost of [{ x: 5000, y: 5000 }, { x: -9000, y: 300 }, { x: 400, y: -3000 }, { x: -32000, y: -32000 }]) {
    const cat = nearestReachable(lost, [PRIMARY]);
    assert.ok(insideWorkArea(cat, PRIMARY.workArea), JSON.stringify({ lost, cat }));
  }
  const edge = nearestReachable({ x: 1900, y: 500 }, [PRIMARY]);
  assert.equal(edge.y, 500, "only the axis that is off screen moves");
  assert.equal(edge.x + CAT_BODY.x + CAT_BODY.width, 1920);
});

test("transparent margins may hang past an edge while the body stays visible", () => {
  const cat = { x: -CAT_BODY.x, y: 300 };
  assert.equal(isReachable(cat, [PRIMARY]), true);
  assert.deepEqual(nearestReachable(cat, [PRIMARY]), cat);
  assert.equal(isReachable({ x: -CAT_BODY.x - 1, y: 300 }, [PRIMARY]), false);
});

test("negative coordinates on a monitor left of the primary are kept", () => {
  const displays = [PRIMARY, LEFT];
  const cat = { x: -1200, y: 600 };
  assert.equal(isReachable(cat, displays), true);
  assert.deepEqual(nearestReachable(cat, displays), cat);
  const beyond = nearestReachable({ x: -2600, y: 600 }, displays);
  assert.equal(beyond.x, -1920 - CAT_BODY.x);
  assert.equal(displayMatching(bodyRect(beyond), displays).id, LEFT.id);
});

test("the cat can straddle two side-by-side monitors", () => {
  const displays = [PRIMARY, LEFT];
  const straddle = { x: -CAT_BODY.x - CAT_BODY.width / 2, y: 400 };
  assert.equal(isReachable(straddle, displays), true);
  assert.deepEqual(nearestReachable(straddle, displays), straddle);
  assert.equal(isReachable(straddle, [PRIMARY]), false);
});

test("a gap between monitors of different heights is not usable screen", () => {
  const tall = display(1, 0, 0, 1920, 1080, { taskbar: 0 });
  const short = display(2, 1920, 0, 1280, 720, { taskbar: 0 });
  const displays = [tall, short];
  const cat = nearestReachable({ x: 1900, y: 1000 }, displays);
  assert.ok(isReachable(cat, displays));
  assert.ok(insideWorkArea(cat, tall.workArea) || insideWorkArea(cat, short.workArea));
});

test("a reduced work area moves the cat off the taller taskbar", () => {
  const cat = defaultCatPosition(PRIMARY.workArea);
  const taller = display(1, 0, 0, 1920, 1080, { taskbar: 200 });
  assert.equal(isReachable(cat, [taller]), false);
  const moved = resolvePlacement({ cat, displayId: 1, relative: relativeIn(cat, PRIMARY.workArea) }, [taller]);
  assert.ok(insideWorkArea(moved.cat, taller.workArea));
  assert.equal(moved.displaced, false);
  assert.equal(moved.cat.x, cat.x, "the horizontal spot is kept");
  const before = relativeIn(cat, PRIMARY.workArea).y;
  assert.ok(Math.abs(relativeIn(moved.cat, taller.workArea).y - before) < 0.01, "same relative height above the taskbar");
});

test("a work area smaller than the cat centers him without NaN", () => {
  const tiny = display(7, 100, 100, 80, 60, { taskbar: 0 });
  const cat = nearestReachable({ x: 3000, y: 3000 }, [tiny]);
  assert.ok(Number.isInteger(cat.x) && Number.isInteger(cat.y));
  const body = bodyRect(cat);
  assert.ok(Math.abs(body.x + body.width / 2 - 140) <= 1);
  assert.ok(Math.abs(body.y + body.height / 2 - 130) <= 1);
  assert.deepEqual(fromRelative({ x: 0.3, y: 0.9 }, tiny.workArea), cat);
});

test("relative placement survives a resolution change on the same monitor", () => {
  const cat = defaultCatPosition(PRIMARY.workArea);
  const intent = { cat, displayId: 1, relative: relativeIn(cat, PRIMARY.workArea) };
  const smaller = display(1, 0, 0, 1280, 720);
  const placed = resolvePlacement(intent, [smaller]);
  assert.equal(placed.displaced, false);
  assert.ok(insideWorkArea(placed.cat, smaller.workArea));
  const before = relativeIn(cat, PRIMARY.workArea);
  const after = relativeIn(placed.cat, smaller.workArea);
  assert.ok(Math.abs(before.x - after.x) < 0.01 && Math.abs(before.y - after.y) < 0.01);
  assert.deepEqual(resolvePlacement(intent, [PRIMARY]).cat, cat, "back at the old resolution he returns to his spot");
});

test("a disconnected secondary monitor relocates him, and reconnecting brings him back", () => {
  const intent = { cat: { x: -500, y: 700 }, displayId: LEFT.id, relative: relativeIn({ x: -500, y: 700 }, LEFT.workArea) };
  const gone = resolvePlacement(intent, [PRIMARY]);
  assert.equal(gone.displaced, true);
  assert.equal(gone.displayId, PRIMARY.id);
  assert.ok(insideWorkArea(gone.cat, PRIMARY.workArea));
  const back = resolvePlacement(intent, [PRIMARY, LEFT]);
  assert.equal(back.displaced, false);
  assert.deepEqual(back.cat, intent.cat);
});

test("changed display ids keep a spot that is still on screen", () => {
  const cat = { x: 600, y: 500 };
  const placed = resolvePlacement({ cat, displayId: 999, relative: { x: 0.5, y: 0.5 } }, [PRIMARY]);
  assert.deepEqual(placed.cat, cat);
  assert.equal(placed.displayId, PRIMARY.id);
  assert.equal(placed.displaced, false);
});

test("a saved position from another layout falls back to the nearest monitor", () => {
  const placed = resolvePlacement({ cat: { x: 40000, y: -40000 }, displayId: 42, relative: { x: 1, y: 1 } }, [PRIMARY, LEFT]);
  assert.ok(isReachable(placed.cat, [PRIMARY, LEFT]));
  assert.equal(placed.displaced, true);
});

test("different scale factors use the DIP work area of each monitor", () => {
  const hiDpi = { id: 3, scaleFactor: 1.5, bounds: { x: 1920, y: 0, width: 1707, height: 960 }, workArea: { x: 1920, y: 0, width: 1707, height: 912 } };
  const displays = [PRIMARY, hiDpi];
  const cat = { x: 3400, y: 700 };
  const placed = nearestReachable(cat, displays);
  assert.ok(insideWorkArea(placed, hiDpi.workArea));
  assert.equal(displayMatching(bodyRect(placed), displays).id, hiDpi.id);
  const corner = fromRelative({ x: 1, y: 1 }, hiDpi.workArea);
  assert.equal(bodyRect(corner).x + CAT_BODY.width, 1920 + 1707);
  assert.equal(bodyRect(corner).y + CAT_BODY.height, 912);
});

test("opening and closing the speech bubble never moves the cat", () => {
  const spots = [
    defaultCatPosition(PRIMARY.workArea),
    { x: -CAT_BODY.x, y: 400 },
    { x: 1920 - CAT_BODY.x - CAT_BODY.width, y: 400 },
    { x: 800, y: -CAT_BODY.y },
    { x: -1500, y: 20 },
  ];
  for (const cat of spots) {
    const area = displayMatching(bodyRect(cat), [PRIMARY, LEFT]).workArea;
    for (const bubble of [false, true]) {
      const layout = petLayout(cat, { bubble, workArea: area });
      assert.equal(layout.bounds.x + layout.catOffset.x, cat.x);
      assert.equal(layout.bounds.y + layout.catOffset.y, cat.y);
      assert.equal(layout.bounds.width % 2, 0, "even width keeps the centered canvas on whole pixels");
      assert.equal(layout.bounds.x + layout.bounds.width / 2, cat.x + FRAME_WIDTH / 2, "window stays centered on the cat");
    }
  }
});

test("the bubble shifts and flips to stay on screen", () => {
  const area = PRIMARY.workArea;
  const centered = petLayout({ x: 800, y: 600 }, { bubble: true, workArea: area });
  assert.deepEqual(centered.bubble, { placement: "above", offsetX: 0 });
  assert.equal(centered.bounds.y + centered.bounds.height, 600 + FRAME_HEIGHT);

  const rightCat = { x: 1920 - CAT_BODY.x - CAT_BODY.width, y: 600 };
  const right = petLayout(rightCat, { bubble: true, workArea: area });
  const rightBubbleEdge = rightCat.x + FRAME_WIDTH / 2 + right.bubble.offsetX + BUBBLE_WIDTH / 2;
  assert.ok(right.bubble.offsetX < 0);
  assert.ok(rightBubbleEdge <= 1920 - BUBBLE_EDGE);

  const leftCat = { x: -CAT_BODY.x, y: 600 };
  const left = petLayout(leftCat, { bubble: true, workArea: area });
  assert.ok(left.bubble.offsetX > 0);
  assert.ok(leftCat.x + FRAME_WIDTH / 2 + left.bubble.offsetX - BUBBLE_WIDTH / 2 >= BUBBLE_EDGE);

  const top = petLayout({ x: 800, y: 10 }, { bubble: true, workArea: area });
  assert.equal(top.bubble.placement, "below");
  assert.equal(top.bounds.y, 10);
});

test("the conversation panel opens beside the cat on the cat's monitor", () => {
  const cat = { x: 600, y: 600 };
  const right = panelBounds(cat, PRIMARY.workArea, PANEL);
  assert.ok(right.x > cat.x + FRAME_WIDTH);
  assert.ok(containsRect(PRIMARY.workArea, right));

  const corner = defaultCatPosition(PRIMARY.workArea);
  const left = panelBounds(corner, PRIMARY.workArea, PANEL);
  assert.ok(left.x + left.width < corner.x);
  assert.ok(containsRect(PRIMARY.workArea, left));

  const secondary = panelBounds({ x: -300, y: 50 }, LEFT.workArea, PANEL);
  assert.ok(containsRect(LEFT.workArea, secondary), JSON.stringify(secondary));

  const short = display(5, 0, 0, 1024, 400, { taskbar: 0 });
  const squeezed = panelBounds({ x: 300, y: 200 }, short.workArea, PANEL);
  assert.ok(containsRect(short.workArea, squeezed), JSON.stringify(squeezed));
});


test("Hearth Balloon tail follows the side of the cat without leaving the panel window", () => {
  const middle = { x: 600, y: 600 };
  const right = panelShellLayout(middle, PRIMARY.workArea, PANEL);
  assert.equal(right.tail.edge, "left", "cat is left of the panel");
  assert.ok(right.bounds.x > middle.x + FRAME_WIDTH);
  assert.ok(containsRect(PRIMARY.workArea, right.bounds));
  assert.ok(right.tail.top >= 24 && right.tail.top + 24 <= right.bounds.height);
  assert.deepEqual(panelBounds(middle, PRIMARY.workArea, PANEL), right.bounds);

  const catAtRight = defaultCatPosition(PRIMARY.workArea);
  const left = panelShellLayout(catAtRight, PRIMARY.workArea, PANEL);
  assert.equal(left.tail.edge, "right", "cat is right of the panel");
  assert.ok(left.bounds.x + left.bounds.width < catAtRight.x);
  assert.ok(containsRect(PRIMARY.workArea, left.bounds));

  // The coordinate passed in is never changed when opening or moving the panel.
  assert.deepEqual(middle, { x: 600, y: 600 });
});

test("panel tail clamps at upper and lower edges and follows the head where possible", () => {
  const area = PRIMARY.workArea;
  for (const cat of [{ x: 650, y: -CAT_BODY.y }, { x: 650, y: 960 }]) {
    const { bounds, tail } = panelShellLayout(cat, area, PANEL);
    assert.ok(containsRect(area, bounds));
    assert.ok(tail.top >= 24 && tail.top <= bounds.height - 60);
    assert.ok(tail.top + 24 <= bounds.height);
  }
  const center = panelShellLayout({ x: 650, y: 500 }, area, PANEL);
  const wantedHeadY = 500 + 34;
  assert.ok(Math.abs(center.bounds.y + center.tail.top + 12 - wantedHeadY) <= 1);
});

test("panel shell works on a negative-coordinate monitor, HiDPI and constrained work areas", () => {
  const negative = panelShellLayout({ x: -1400, y: 200 }, LEFT.workArea, PANEL);
  assert.ok(containsRect(LEFT.workArea, negative.bounds), JSON.stringify(negative));

  const hiDpi = display(4, 1920, -120, 1200, 750, { taskbar: 42, scaleFactor: 1.5 });
  const dpi = panelShellLayout({ x: 2700, y: 480 }, hiDpi.workArea, PANEL);
  assert.ok(containsRect(hiDpi.workArea, dpi.bounds));
  assert.equal(dpi.bounds.width, PANEL.width, "Electron geometry stays in DIP, not multiplied by scale factor");

  const short = display(5, 100, 100, 320, 350, { taskbar: 0 });
  const squeezed = panelShellLayout({ x: 250, y: 200 }, short.workArea, PANEL);
  assert.ok(containsRect(short.workArea, squeezed.bounds));
  assert.equal(squeezed.bounds.width, 320);
  assert.ok(squeezed.bounds.height <= short.workArea.height);
  assert.ok(Number.isFinite(squeezed.tail.top));
});

test("the tail can relocate after a display change without moving Dinosaurio", () => {
  const cat = { x: 1200, y: 600 };
  const before = panelShellLayout(cat, PRIMARY.workArea, PANEL);
  const resized = display(1, 0, 0, 1440, 900);
  const after = panelShellLayout(cat, resized.workArea, PANEL);
  assert.equal(before.tail.edge, "left");
  assert.equal(after.tail.edge, "right");
  assert.deepEqual(cat, { x: 1200, y: 600 });
  assert.ok(containsRect(resized.workArea, after.bounds));
});
