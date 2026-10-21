import assert from "node:assert/strict";
import test from "node:test";
import { MIN_CAT_PIXELS, findJumps, isFur, largestFurBlob } from "./check-pet-frames.mjs";

const FUR = [241, 179, 82];
const BUTTON = [227, 155, 58];

/** A synthetic RGB frame: dark background, a fur block (the cat), optionally a small orange button. */
function frame(width, height, cat, button = null) {
  const rgb = new Uint8Array(width * height * 3);
  const paint = ([x0, y0, x1, y1], color) => {
    for (let y = y0; y <= y1; y += 1) for (let x = x0; x <= x1; x += 1) rgb.set(color, (y * width + x) * 3);
  };
  if (cat) paint(cat, FUR);
  if (button) paint(button, BUTTON);
  return rgb;
}

test("Dinosaurio's fur reads as fur; the bubble surface and the dark desktop do not", () => {
  assert.equal(isFur(...FUR), true);
  assert.equal(isFur(0xff, 0xfb, 0xf5), false, "--dp-surface");
  assert.equal(isFur(0, 0, 0), false);
});

test("the largest fur blob is the cat, not a small orange button", () => {
  const blob = largestFurBlob(frame(120, 90, [40, 30, 79, 69], [5, 5, 12, 12]), 120, 90);
  assert.deepEqual(blob.box, [40, 30, 79, 69]);
  assert.equal(blob.pixels, 40 * 40);
});

test("a pose change that keeps his feet down passes; a jump or a missing cat is reported", () => {
  const sitting = { pixels: 2000, box: [40, 30, 79, 69] };
  const lying = { pixels: 1800, box: [30, 50, 95, 70] };
  const jumped = { pixels: 2000, box: [-10, -100, 29, -61] };
  const result = findJumps([sitting, lying, sitting, jumped, null, { pixels: MIN_CAT_PIXELS - 1, box: [40, 30, 79, 69] }, sitting]);
  assert.equal(result.ground, 69);
  assert.deepEqual(result.jumps, [
    { frame: 3, kind: "off-ground", by: -130 },
    { frame: 4, kind: "missing" },
    { frame: 5, kind: "missing" },
  ]);
  assert.deepEqual(findJumps([sitting, lying, sitting]).jumps, []);
  assert.equal(findJumps([sitting, { pixels: 2000, box: [40, 30, 79, 73] }], { scale: 2 }).jumps.length, 0, "4 analysed px = 8 recording px is within tolerance");
});
