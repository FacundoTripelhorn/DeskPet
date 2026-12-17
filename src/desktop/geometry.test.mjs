import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { decodePng } from "../../scripts/png-rgba.mjs";
import { CLIPS, FRAME_HEIGHT, FRAME_WIDTH, IDLE_CLIPS } from "../pet/catalog.mjs";
import {
  BUBBLE_MAX_HEIGHT,
  CAT_BODY,
  DEFAULT_INSET,
  PET_CAT_TOP,
  PET_HEIGHT,
  PET_WIDTH,
  PET_WINDOW_HEIGHT,
  QUICK_EDGE,
  QUICK_MAX_HEIGHT,
  QUICK_MIN_HEIGHT,
  QUICK_POINTER_MARGIN,
  QUICK_REACH,
  QUICK_WIDTH,
  bodyRect,
  containsRect,
  displayMatching,
  isReachable,
  nearestReachable,
} from "./geometry.mjs";
import {
  defaultCatPosition,
  fromRelative,
  relativeIn,
  resolvePlacement,
} from "./placement.mjs";
import {
  Placement,
  panelBounds,
  panelShellLayout,
  petLayout,
  quickBubbleLayout,
  quickBubbleRect,
  speechBubbleLayout,
} from "./window-layout.mjs";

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
  const idleFrames = IDLE_CLIPS.flatMap((name) => CLIPS[name].frames);
  const spriteDir = join(dirname(fileURLToPath(import.meta.url)), "../pet/sprites/dinosaurio");
  const box = { x: CAT_BODY.x, y: CAT_BODY.y, width: CAT_BODY.width, height: CAT_BODY.height };
  assert.ok(containsRect({ x: 0, y: 0, width: FRAME_WIDTH, height: FRAME_HEIGHT }, box));
  for (const frame of idleFrames) {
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

test("first-run placement keeps Dinosaurio on the previous bottom-right spot", () => {
  const cat = defaultCatPosition(PRIMARY.workArea);
  // The spot is unchanged from when the window was only as big as him (PET_WIDTH × PET_HEIGHT).
  assert.deepEqual(cat, {
    x: 1920 - DEFAULT_INSET - PET_WIDTH + 8,
    y: 1080 - 48 - DEFAULT_INSET - PET_HEIGHT + 16,
  });
  const layout = petLayout(cat, { workArea: PRIMARY.workArea });
  assert.deepEqual({ x: layout.bounds.x + layout.catOffset.x, y: layout.bounds.y + layout.catOffset.y }, cat);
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
  // Like the Quick Bubble: centred on his body, with the pointer on it.
  const { placement, offsetX, pointerX, inset } = quickBubbleLayout({ x: 800, y: 600 }, area);
  assert.deepEqual(centered.bubble, { placement, offsetX, pointerX, inset });
  assert.equal(centered.bubble.placement, "above");
  assert.equal(centered.bubble.pointerX, QUICK_WIDTH / 2, "the pointer sits in the middle, on his body");
  assert.equal(centered.bounds.y + centered.catOffset.y, 600);

  const rightCat = { x: 1920 - CAT_BODY.x - CAT_BODY.width, y: 600 };
  const right = petLayout(rightCat, { bubble: true, workArea: area });
  const rightBubbleEdge = rightCat.x + FRAME_WIDTH / 2 + right.bubble.offsetX + QUICK_WIDTH / 2;
  assert.ok(right.bubble.offsetX < 0);
  assert.ok(rightBubbleEdge <= 1920 - QUICK_EDGE);
  assert.ok(right.bubble.pointerX > QUICK_WIDTH / 2, "the pointer moves along to stay on him");

  const leftCat = { x: -CAT_BODY.x, y: 600 };
  const left = petLayout(leftCat, { bubble: true, workArea: area });
  assert.ok(left.bubble.offsetX > 0);
  assert.ok(leftCat.x + FRAME_WIDTH / 2 + left.bubble.offsetX - QUICK_WIDTH / 2 >= QUICK_EDGE);

  const top = petLayout({ x: 800, y: 10 }, { bubble: true, workArea: area });
  assert.equal(top.bubble.placement, "below");
  assert.equal(top.bounds.y + top.catOffset.y, 10);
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

// ---- Quick Bubble ----

const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

function quickAt(cat, area) {
  const layout = petLayout(cat, { quick: true, workArea: area });
  return { layout, rect: quickBubbleRect(layout), body: bodyRect(cat) };
}

function assertQuickIsSound(cat, area, label) {
  const { layout, rect, body } = quickAt(cat, area);
  assert.ok(containsRect(area, rect), `${label}: bubble ${JSON.stringify(rect)} leaves ${JSON.stringify(area)}`);
  assert.equal(overlaps(rect, body), false, `${label}: bubble covers the cat`);
  assert.equal(rect.width, QUICK_WIDTH);
  assert.ok(rect.height >= QUICK_MIN_HEIGHT && rect.height <= QUICK_MAX_HEIGHT, `${label}: height ${rect.height}`);
  const { pointerX } = layout.quick;
  assert.ok(pointerX >= QUICK_POINTER_MARGIN && pointerX <= QUICK_WIDTH - QUICK_POINTER_MARGIN, `${label}: pointer ${pointerX}`);
  // The pointer lands on the cat's body, not on empty screen.
  const tipX = rect.x + pointerX;
  assert.ok(tipX >= body.x - 1 && tipX <= body.x + body.width + 1 || pointerX === QUICK_POINTER_MARGIN || pointerX === QUICK_WIDTH - QUICK_POINTER_MARGIN, `${label}: pointer misses the cat`);
  // The cat does not move when the window grows around him.
  assert.deepEqual({ x: layout.bounds.x + layout.catOffset.x, y: layout.bounds.y + layout.catOffset.y }, cat, `${label}: cat moved`);
  assert.ok(containsRect(layout.bounds, rect), `${label}: bubble outside its own window`);
  return layout;
}

test("the Quick Bubble sits above a cat in the middle of the screen, centered on his body", () => {
  const cat = { x: 800, y: 600 };
  const layout = assertQuickIsSound(cat, PRIMARY.workArea, "middle");
  assert.equal(layout.quick.placement, "above");
  assert.equal(layout.quick.maxHeight, QUICK_MAX_HEIGHT);
  const rect = quickBubbleRect(layout);
  assert.equal(rect.x + QUICK_WIDTH / 2, cat.x + CAT_BODY.x + CAT_BODY.width / 2);
  assert.equal(layout.bubble, null, "the reply preview is not laid out at the same time");
});

test("the Quick Bubble flips below near the top edge and stays on screen", () => {
  const layout = assertQuickIsSound({ x: 800, y: 10 }, PRIMARY.workArea, "top");
  assert.equal(layout.quick.placement, "below");
  const { rect } = quickAt({ x: 800, y: 10 }, PRIMARY.workArea);
  assert.ok(rect.y > 10 + CAT_BODY.y + CAT_BODY.height, "below the body");
});

test("the Quick Bubble stays above a cat resting on the taskbar edge", () => {
  const area = PRIMARY.workArea;
  const cat = { x: 800, y: area.y + area.height - CAT_BODY.y - CAT_BODY.height };
  assert.equal(assertQuickIsSound(cat, area, "bottom").quick.placement, "above");
});

test("the Quick Bubble slides sideways at the left and right edges and the pointer follows the cat", () => {
  const area = PRIMARY.workArea;
  const left = assertQuickIsSound({ x: area.x - CAT_BODY.x, y: 500 }, area, "left");
  const right = assertQuickIsSound({ x: area.x + area.width - CAT_BODY.x - CAT_BODY.width, y: 500 }, area, "right");
  assert.ok(left.quick.offsetX > 0, "shifted right of the cat");
  assert.ok(right.quick.offsetX < 0, "shifted left of the cat");
  assert.equal(quickBubbleRect(left).x, area.x + QUICK_EDGE);
  assert.equal(quickBubbleRect(right).x + QUICK_WIDTH, area.x + area.width - QUICK_EDGE);
  assert.ok(left.quick.pointerX < QUICK_WIDTH / 2);
  assert.ok(right.quick.pointerX > QUICK_WIDTH / 2);
});

test("the Quick Bubble fits at all four corners of every work area", () => {
  for (const area of [PRIMARY.workArea, LEFT.workArea]) {
    const left = area.x - CAT_BODY.x;
    const right = area.x + area.width - CAT_BODY.x - CAT_BODY.width;
    const top = area.y - CAT_BODY.y;
    const bottom = area.y + area.height - CAT_BODY.y - CAT_BODY.height;
    for (const [name, cat] of Object.entries({ topLeft: { x: left, y: top }, topRight: { x: right, y: top }, bottomLeft: { x: left, y: bottom }, bottomRight: { x: right, y: bottom } })) {
      assertQuickIsSound(cat, area, name);
    }
  }
});

test("the Quick Bubble is sound everywhere across monitors with different origins, taskbars and DPI", () => {
  const top = display(3, 0, -1080, 1920, 1080, { taskbar: 0 });
  const sideTaskbar = { id: 4, scaleFactor: 1.25, bounds: { x: 1920, y: 0, width: 1536, height: 864 }, workArea: { x: 1920 + 60, y: 0, width: 1536 - 60, height: 864 } };
  // A 4K display at 200%: Electron reports DIP, so the work area is 1920x1040, not 3840x2080.
  const hiDpi = display(5, 4000, 100, 1920, 1080, { taskbar: 40, scaleFactor: 2 });
  for (const item of [PRIMARY, LEFT, top, sideTaskbar, hiDpi]) {
    const area = item.workArea;
    for (let ix = 0; ix <= 8; ix++) {
      for (let iy = 0; iy <= 8; iy++) {
        const span = { x: area.width - CAT_BODY.width, y: area.height - CAT_BODY.height };
        const cat = { x: Math.round(area.x - CAT_BODY.x + (span.x * ix) / 8), y: Math.round(area.y - CAT_BODY.y + (span.y * iy) / 8) };
        assertQuickIsSound(cat, area, `display ${item.id} @${ix},${iy}`);
      }
    }
  }
});

test("the Quick Bubble does not change window size while a reply grows, and ignores content height", () => {
  const cat = { x: 800, y: 600 };
  const a = petLayout(cat, { quick: true, workArea: PRIMARY.workArea });
  const b = petLayout(cat, { quick: true, workArea: PRIMARY.workArea });
  assert.deepEqual(a, b);
  assert.equal(a.bounds.height >= QUICK_MAX_HEIGHT + CAT_BODY.height, true, "sized for the tallest bubble");
});

test("the Quick Bubble placement is stable as the cat moves one pixel at a time", () => {
  const area = PRIMARY.workArea;
  let last = null;
  let flips = 0;
  for (let y = area.y; y < area.y + area.height - 90; y++) {
    const { placement } = quickBubbleLayout({ x: 800, y }, area);
    if (last && placement !== last) flips += 1;
    last = placement;
  }
  assert.equal(flips, 1, "one flip, from below to above, never flickering");
});

test("a work area too small for the bubble shrinks it to its minimum instead of overflowing silently", () => {
  const tiny = { x: 0, y: 0, width: 800, height: 120 };
  const place = quickBubbleLayout({ x: 300, y: 10 }, tiny);
  assert.equal(place.maxHeight, QUICK_MIN_HEIGHT);
  const roomy = quickBubbleLayout({ x: 300, y: 600 }, PRIMARY.workArea);
  assert.equal(roomy.maxHeight, QUICK_MAX_HEIGHT);
});

test("without a work area the bubble centers above the cat", () => {
  const place = quickBubbleLayout({ x: 100, y: 100 }, null);
  assert.equal(place.placement, "above");
  assert.equal(place.maxHeight, QUICK_MAX_HEIGHT);
});

test("petLayout without quick reports quick: null, and the preview only shows when asked", () => {
  const plain = petLayout({ x: 300, y: 300 }, { workArea: PRIMARY.workArea });
  assert.equal(plain.quick, null);
  assert.equal(plain.bubble, null);
  const preview = petLayout({ x: 300, y: 300 }, { bubble: true, workArea: PRIMARY.workArea });
  assert.equal(preview.quick, null);
  assert.deepEqual(preview.bubble, speechBubbleLayout({ x: 300, y: 300 }, PRIMARY.workArea));
});

// ---- The native window never moves or resizes for a bubble ----

/** A desktop bubble's rectangle at its tallest, the way bubble-place.ts positions it. */
function speechRect(layout, place) {
  const frameTop = layout.bounds.y + PET_CAT_TOP;
  const x = layout.bounds.x + layout.bounds.width / 2 + place.offsetX - QUICK_WIDTH / 2;
  const y = place.placement === "below" ? frameTop + place.inset : frameTop + FRAME_HEIGHT - place.inset - BUBBLE_MAX_HEIGHT;
  return { x, y, width: QUICK_WIDTH, height: BUBBLE_MAX_HEIGHT };
}

function everySpot(item) {
  const area = item.workArea;
  const spots = [];
  for (let ix = 0; ix <= 6; ix++) {
    for (let iy = 0; iy <= 6; iy++) {
      const span = { x: area.width - CAT_BODY.width, y: area.height - CAT_BODY.height };
      spots.push({ x: Math.round(area.x - CAT_BODY.x + (span.x * ix) / 6), y: Math.round(area.y - CAT_BODY.y + (span.y * iy) / 6) });
    }
  }
  return spots;
}

test("opening or closing either bubble never changes the pet window's bounds, anywhere on any monitor", () => {
  const top = display(3, 0, -1080, 1920, 1080, { taskbar: 0 });
  const sideTaskbar = { id: 4, scaleFactor: 1.25, bounds: { x: 1920, y: 0, width: 1536, height: 864 }, workArea: { x: 1980, y: 0, width: 1476, height: 864 } };
  const hiDpi = display(5, 4000, 100, 1920, 1080, { taskbar: 40, scaleFactor: 2 });
  let checked = 0;
  for (const item of [PRIMARY, LEFT, top, sideTaskbar, hiDpi]) {
    for (const cat of everySpot(item)) {
      const states = [{}, { bubble: true }, { quick: true }, { bubble: true, quick: true }]
        .map((flags) => petLayout(cat, { ...flags, workArea: item.workArea }));
      for (const layout of states) {
        assert.deepEqual(layout.bounds, states[0].bounds, `display ${item.id} cat ${JSON.stringify(cat)}: bounds changed with a bubble`);
        assert.deepEqual(layout.catOffset, states[0].catOffset);
      }
      checked += 1;
    }
  }
  assert.ok(checked > 200);
});

test("the cat sits at a constant spot in the window: centered, PET_CAT_TOP from the top", () => {
  for (const cat of [...everySpot(PRIMARY), ...everySpot(LEFT)]) {
    const area = displayMatching(bodyRect(cat), [PRIMARY, LEFT]).workArea;
    const { bounds, catOffset } = petLayout(cat, { quick: true, workArea: area });
    assert.equal(catOffset.y, PET_CAT_TOP);
    assert.equal(bounds.height, PET_WINDOW_HEIGHT);
    assert.equal(bounds.width % 2, 0);
    assert.equal(catOffset.x, bounds.width / 2 - FRAME_WIDTH / 2, "centered, so the renderer can pin him with left: 50%");
    assert.deepEqual({ x: bounds.x + catOffset.x, y: bounds.y + catOffset.y }, cat);
  }
});

test("the fixed window holds both bubbles at their tallest in every placement", () => {
  const sideTaskbar = { id: 4, scaleFactor: 1.25, bounds: { x: 1920, y: 0, width: 1536, height: 864 }, workArea: { x: 1980, y: 0, width: 1476, height: 864 } };
  const placements = new Set();
  for (const item of [PRIMARY, LEFT, sideTaskbar]) {
    for (const cat of everySpot(item)) {
      const quick = petLayout(cat, { quick: true, workArea: item.workArea });
      const preview = petLayout(cat, { bubble: true, workArea: item.workArea });
      assert.ok(containsRect(quick.bounds, quickBubbleRect(quick)), `quick bubble outside the window at ${JSON.stringify(cat)}`);
      assert.ok(containsRect(preview.bounds, speechRect(preview, preview.bubble)), `preview outside the window at ${JSON.stringify(cat)}`);
      placements.add(`quick-${quick.quick.placement}`).add(`speech-${preview.bubble.placement}`);
    }
  }
  assert.deepEqual([...placements].sort(), ["quick-above", "quick-below", "speech-above", "speech-below"], "both sides were exercised");
});

test("the window size changes only when the cat moves near an edge, never with the vertical flip", () => {
  const area = PRIMARY.workArea;
  const sizes = new Set();
  for (let y = area.y - CAT_BODY.y; y < area.y + area.height - CAT_BODY.y - CAT_BODY.height; y += 7) {
    const { bounds } = petLayout({ x: 800, y }, { workArea: area });
    sizes.add(`${bounds.width}x${bounds.height}`);
  }
  assert.equal(sizes.size, 1, "dragging up and down the middle of the screen never resizes the window");
});

test("a desktop bubble goes below him unless its tallest form fits above", () => {
  const top = PRIMARY.workArea.y;
  assert.ok(BUBBLE_MAX_HEIGHT <= QUICK_MAX_HEIGHT, "the window's room for the Quick Bubble holds every desktop bubble");
  // His body's top, less the pointer's reach, must leave the tallest bubble QUICK_EDGE inside.
  const just = { x: 300, y: top + QUICK_EDGE + BUBBLE_MAX_HEIGHT + QUICK_REACH - CAT_BODY.y };
  assert.equal(speechBubbleLayout(just, PRIMARY.workArea).placement, Placement.ABOVE);
  const short = { x: 300, y: just.y - 1 };
  assert.equal(speechBubbleLayout(short, PRIMARY.workArea).placement, Placement.BELOW, "one pixel short of the tallest bubble");
});
