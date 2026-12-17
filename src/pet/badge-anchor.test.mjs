import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { decodePng } from "../../scripts/png-rgba.mjs";
import { PET_CAT_TOP } from "../desktop/geometry.mjs";
import { BADGE_GAP, BADGE_SIZE, badgeAnchor, badgeDescription, badgeLabel, mirrorImage, RGBA_CHANNELS, ALPHA_CHANNEL } from "./badge-anchor.mjs";
import { CLIPS, FRAME_HEIGHT, FRAME_WIDTH } from "./catalog.mjs";

/*
 * Approved design E: the unread badge follows the pet's outline. These tests use
 * synthetic shapes and whatever pet the catalog ships, so new art or another pet is covered
 * without editing them (the user asked that the badge work whichever pet is installed).
 */

const here = path.dirname(fileURLToPath(import.meta.url));

/** A transparent frame with opaque rectangles, as RGBA. */
function frame(width, height, rects) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (const [x0, y0, x1, y1] of rects) {
    for (let y = y0; y <= y1; y += 1) for (let x = x0; x <= x1; x += 1) data[(y * width + x) * 4 + 3] = 255;
  }
  return { width, height, data };
}

const overlap = Math.round(BADGE_SIZE / 3);

test("the badge sits a clear gap right of the figure's upper part, at its top's height", () => {
  assert.equal(BADGE_GAP, 6, "the approved separation");
  // A sitting pet: a head on a body.
  const sitting = frame(200, 100, [[80, 20, 110, 45], [70, 46, 120, 99]]);
  assert.deepEqual(badgeAnchor(sitting), { x: 111 + BADGE_GAP, y: 20 - (BADGE_SIZE - overlap), found: true });
  // The same pet moved anywhere: the badge moves with it.
  const moved = frame(200, 100, [[30, 50, 60, 75], [20, 76, 70, 99]]);
  assert.deepEqual(badgeAnchor(moved), { x: 61 + BADGE_GAP, y: 50 - (BADGE_SIZE - overlap), found: true });
});

test("a sloped or turned head gets the same gap at the badge's height, not from a lower edge", () => {
  // The head's outline steps right as it goes down: x 100, then 112, then widest (x 118) below
  // where the badge sits.
  const turned = frame(200, 100, [[60, 20, 100, 29], [60, 30, 112, 39], [60, 40, 118, 49], [50, 50, 140, 99]]);
  const anchor = badgeAnchor(turned);
  // The corner near the right edge is the step at y 30; the badge covers rows 18..35, where the
  // outline reaches x 112 (not the 118 lower down).
  assert.equal(anchor.y, 30 - (BADGE_SIZE - overlap));
  assert.equal(anchor.x, 113 + BADGE_GAP);
});

test("a low, wide pose uses the top of the figure, not a paw or tail at the bottom", () => {
  // Lying down: head at the top right, a long tail along the ground reaching further right.
  const lying = frame(200, 100, [[60, 70, 120, 90], [100, 62, 125, 70], [121, 95, 190, 99]]);
  const anchor = badgeAnchor(lying);
  assert.equal(anchor.x, 126 + BADGE_GAP, "the head, not the tail at x 190");
  assert.equal(anchor.y, 62 - (BADGE_SIZE - overlap));
});

test("a blank or unreadable frame falls back to the frame's top-right corner", () => {
  assert.deepEqual(badgeAnchor(frame(200, 100, [])), { x: 200 - BADGE_SIZE - 4, y: 0, found: false });
  assert.equal(badgeAnchor({ width: 200, height: 100, data: [] }).found, false);
  assert.equal(badgeAnchor(undefined).found, false);
});

test("a figure touching the frame's right edge never pushes the badge past the frame", () => {
  const edge = frame(100, 60, [[60, 10, 99, 59]]);
  assert.equal(badgeAnchor(edge).x, 100, "beside the frame, where the pet window has room");
});

test("for every frame of the installed pet, the badge sits the gap beside its outline and inside the window", () => {
  const files = [...new Set(Object.values(CLIPS).flatMap((clip) => clip.frames.map((f) => f.file)))];
  // Whichever pet directory the catalog's frames live in (today: dinosaurio).
  const spriteRoot = path.join(here, "sprites");
  const dir = readdirSync(spriteRoot).map((name) => path.join(spriteRoot, name))
    .find((candidate) => files.every((file) => readdirSync(candidate).includes(file)));
  assert.ok(dir, "the catalog's frames exist");
  for (const file of files) {
    const { width, height, rgba } = decodePng(readFileSync(path.join(dir, file)));
    assert.equal(width, FRAME_WIDTH);
    assert.equal(height, FRAME_HEIGHT);
    const anchor = badgeAnchor({ width, height, data: rgba });
    assert.equal(anchor.found, true, file);
    // Inside the pet window: it reserves PET_CAT_TOP above the frame and spans past its sides.
    assert.ok(anchor.y >= -PET_CAT_TOP && anchor.y + BADGE_SIZE <= height, `${file} vertical`);
    assert.ok(anchor.x >= 0 && anchor.x <= width, `${file} horizontal`);
    // On the outline's corner, not over the figure: the widest badge ("9+", 24 px) covers little.
    let covered = 0;
    let total = 0;
    for (let y = anchor.y; y < anchor.y + BADGE_SIZE; y += 1) {
      for (let x = anchor.x; x < anchor.x + 24; x += 1) {
        total += 1;
        if (x >= 0 && y >= 0 && x < width && y < height && rgba[(y * width + x) * 4 + 3] > 24) covered += 1;
      }
    }
    assert.ok(covered / total <= 0.12, `${file}: badge covers ${(100 * covered / total).toFixed(1)}% of it`);
    // Beside it, exactly the gap away: on the badge's rows, the outline ends BADGE_GAP pixels
    // left of the badge, and nothing opaque fills that gap.
    let edge = -1;
    for (let y = Math.max(0, anchor.y); y < Math.min(height, anchor.y + BADGE_SIZE); y += 1) {
      for (let x = Math.min(width - 1, anchor.x + 23); x > edge; x -= 1) {
        if (rgba[(y * width + x) * 4 + 3] > 24) {
          edge = x;
          break;
        }
      }
    }
    assert.equal(anchor.x - 1 - edge, BADGE_GAP, `${file}: the badge is ${BADGE_GAP} px clear of the outline`);
  }
});

test("the label is the count, capped at 9+, and the description says it in words", () => {
  assert.equal(badgeLabel(0), null);
  assert.equal(badgeLabel(undefined), null);
  assert.equal(badgeLabel(1), "1");
  assert.equal(badgeLabel(9), "9");
  assert.equal(badgeLabel(10), "9+");
  assert.equal(badgeLabel(250), "9+");
  assert.equal(badgeDescription(0), null);
  assert.equal(badgeDescription(1), "1 reply is waiting to be read.");
  assert.equal(badgeDescription(12), "12 replies are waiting to be read.");
});

test("a mirrored frame is the same pixels flipped left to right", () => {
  const OPAQUE = 255;
  const width = 3;
  const image = { width, height: 1, data: new Uint8ClampedArray(width * RGBA_CHANNELS) };
  image.data[ALPHA_CHANNEL] = OPAQUE;
  const flipped = mirrorImage(image);
  const alphas = [0, 1, 2].map((x) => flipped.data[x * RGBA_CHANNELS + ALPHA_CHANNEL]);
  assert.deepEqual(alphas, [0, 0, OPAQUE]);
  assert.deepEqual(mirrorImage(flipped).data, image.data);
});
