import assert from "node:assert/strict";
import test from "node:test";
import { Readable } from "node:stream";
import { MIN_CAT_PIXELS, assertDecoded, findJumps, isFur, largestFurBlob, parseCrop, readFrames } from "./check-pet-frames.mjs";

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

test("frames are read whole across chunk boundaries, and a partial tail is reported", async () => {
  const frameBytes = 6;
  const bytes = Buffer.from([1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 3, 3]);
  const seen = [];
  const read = await readFrames(Readable.from([bytes.subarray(0, 4), bytes.subarray(4, 9), bytes.subarray(9)]), frameBytes, (frame) => seen.push(frame[0]));
  assert.deepEqual(seen, [1, 2]);
  assert.deepEqual(read, { frames: 2, leftover: 2 });
});

test("a failed or empty decode is never a pass (Codex P2)", () => {
  assert.doesNotThrow(() => assertDecoded({ exitCode: 0, frames: 540, leftover: 0 }));
  assert.throws(() => assertDecoded({ exitCode: 1, frames: 540, leftover: 0 }), /exited with code 1.*nothing is certified/);
  assert.throws(() => assertDecoded({ exitCode: "signal SIGKILL", frames: 12, leftover: 0 }), /signal SIGKILL/);
  assert.throws(() => assertDecoded({ exitCode: 0, frames: 0, leftover: 0 }), /no frames.*nothing is certified/);
  assert.throws(() => assertDecoded({ exitCode: 0, frames: 10, leftover: 7 }), /middle of a frame/);
});

test("--crop must be four whole numbers with a real size", () => {
  assert.deepEqual(parseCrop("1100,300,820,780"), [1100, 300, 820, 780]);
  assert.deepEqual(parseCrop(" 0, 0, 640, 480 "), [0, 0, 640, 480]);
  for (const bad of ["1100,300,820", "a,b,c,d", "10,10,0,100", "-1,0,10,10", "1.5,0,10,10", undefined]) {
    assert.throws(() => parseCrop(bad), /--crop needs x,y,w,h/, String(bad));
  }
});
